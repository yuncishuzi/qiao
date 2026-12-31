package app

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// planUninstallBefore is planUninstall as it was before the keep-data
// choice (test/win-fast eeb0da01): the full removal must stay exactly this.
func planUninstallBefore() uninstallPlan {
	l := currentLayout()
	protected := protectedDirs()
	seen := map[string]bool{}
	var p uninstallPlan
	addTree := func(dir string) {
		if strings.TrimSpace(dir) == "" {
			return
		}
		dir = filepath.Clean(dir)
		if dir == "." || seen[strings.ToLower(dir)] || !safeTreeToRemove(dir, protected) {
			return
		}
		seen[strings.ToLower(dir)] = true
		p.Trees = append(p.Trees, dir)
	}
	covered := func(dir string) bool {
		for _, t := range []string{l.Local, l.Roaming} {
			if t != "" && pathUnderDir(dir, t) {
				return true
			}
		}
		return false
	}
	if rt := runtimeCacheDir(); !pathUnderDir(rt, l.Install) && !covered(rt) {
		addTree(rt)
	}
	addTree(l.Local)
	addTree(l.Roaming)
	for _, name := range userDataEntries {
		if k := l.Kept[name]; k != "" && !covered(k) {
			addTree(k)
		}
	}
	if l.Install != "" && !covered(l.Install) {
		p.InstallDir = filepath.Clean(l.Install)
		for _, n := range dirNames(p.InstallDir) {
			if isOwnInstallEntry(n) {
				p.Entries = append(p.Entries, filepath.Join(p.InstallDir, n))
			}
		}
	}
	return p
}

// uninstallFixture is a split Windows layout on disk: a picked install
// folder with Qiao's files and the user's, the local data, the roaming
// settings, and workspaces a migration kept in the old folder.
type uninstallFixture struct {
	install, local, roaming, kept string
}

func newUninstallFixture(t *testing.T, withKept bool) uninstallFixture {
	t.Helper()
	isolateConfigDir(t)
	t.Setenv("DSH_RUNTIME_DIR", "")
	root := t.TempDir()
	f := uninstallFixture{
		install: filepath.Join(root, "D", "软件", "Qiao"),
		local:   filepath.Join(root, "Local", "Qiao"),
		roaming: dshGoDir(),
	}
	for _, n := range []string{"qiao.exe", "qiao.exe.old-1", installMarkerName, "dsh-runtime/node.exe", "plugins/a.js",
		"bin/dsh.cmd", "startup.pack", "office/x", "update/ready.json", "external-browser.json", "my-notes.txt"} {
		mustWrite(t, filepath.Join(f.install, filepath.FromSlash(n)), "x")
	}
	for _, n := range []string{"workspaces/org/home.json", "webview/Default/Cookies", "browser-webview/x", "logs/qiao.log"} {
		mustWrite(t, filepath.Join(f.local, filepath.FromSlash(n)), "x")
	}
	for _, n := range []string{"account.json", "install-id", "shell-prefs.json", "window.json", layoutStateName, "qiao.exe", "qiao.exe.old-20261130"} {
		mustWrite(t, filepath.Join(f.roaming, n), "x")
	}
	l := dirLayout{Install: f.install, Local: f.local, Roaming: f.roaming}
	if withKept {
		f.kept = filepath.Join(root, "Old", "Qiao", "workspaces")
		mustWrite(t, filepath.Join(f.kept, "org", "home.json"), "x")
		l.Kept = map[string]string{"workspaces": f.kept}
	}
	setActiveLayout(l)
	t.Cleanup(func() { layoutMu.Lock(); activeLayout = nil; layoutMu.Unlock() })
	return f
}

func TestUninstallPurgeEqualsTodaysPlan(t *testing.T) {
	for _, kept := range []bool{false, true} {
		newUninstallFixture(t, kept)
		if got, want := planUninstall(true), planUninstallBefore(); !reflect.DeepEqual(got, want) {
			t.Fatalf("kept=%v purge plan changed:\n got %+v\nwant %+v", kept, got, want)
		}
		// A runtime set elsewhere, too.
		t.Setenv("DSH_RUNTIME_DIR", filepath.Join(t.TempDir(), "rt"))
		if got, want := planUninstall(true), planUninstallBefore(); !reflect.DeepEqual(got, want) {
			t.Fatalf("kept=%v runtime elsewhere:\n got %+v\nwant %+v", kept, got, want)
		}
	}
	// The old single folder (macOS, an install not yet migrated).
	isolateConfigDir(t)
	mustWrite(t, filepath.Join(dshGoDir(), "qiao.exe"), "x")
	if got, want := planUninstall(true), planUninstallBefore(); !reflect.DeepEqual(got, want) {
		t.Fatalf("single folder:\n got %+v\nwant %+v", got, want)
	}
}

func TestUninstallKeepNeverTouchesData(t *testing.T) {
	f := newUninstallFixture(t, true)
	p := planUninstall(false)
	data := []string{f.local, f.roaming, f.kept}
	for _, tree := range p.Trees {
		for _, d := range data {
			if pathUnderDir(tree, d) || pathUnderDir(d, tree) {
				t.Fatalf("keep plan deletes %s (data %s)", tree, d)
			}
		}
	}
	for _, e := range p.Entries {
		for _, d := range data {
			if pathUnderDir(e, d) || pathUnderDir(d, e) {
				t.Fatalf("keep plan deletes %s (data %s)", e, d)
			}
		}
	}
	if p.InstallDir != f.install || len(p.Entries) == 0 {
		t.Fatalf("keep plan leaves the program: %+v", p)
	}
	// The program goes exactly as with purge.
	if full := planUninstall(true); !reflect.DeepEqual(full.Entries, p.Entries) || full.InstallDir != p.InstallDir {
		t.Fatalf("program entries differ:\nkeep  %+v\npurge %+v", p, full)
	}
	p.removeNow()
	p.sanitized(protectedDirs()).removeNow()
	if got := dirNames(f.install); strings.Join(got, ",") != "my-notes.txt" {
		t.Fatalf("install folder left %v", got)
	}
	for _, f := range []string{
		filepath.Join(f.local, "workspaces", "org", "home.json"), filepath.Join(f.local, "webview", "Default", "Cookies"),
		filepath.Join(f.local, "logs", "qiao.log"), filepath.Join(f.roaming, "account.json"),
		filepath.Join(f.roaming, "shell-prefs.json"), filepath.Join(f.roaming, layoutStateName),
		filepath.Join(f.kept, "org", "home.json"),
	} {
		if _, err := os.Stat(f); err != nil {
			t.Fatalf("data removed: %s", f)
		}
	}
}

// A runtime or install folder that is (or holds) a data folder is never
// deleted as a tree without purge, whatever DSH_RUNTIME_DIR says.
func TestUninstallKeepSkipsTreesHoldingData(t *testing.T) {
	f := newUninstallFixture(t, false)
	t.Setenv("DSH_RUNTIME_DIR", filepath.Dir(f.local))
	for _, tree := range planUninstall(false).Trees {
		if pathUnderDir(f.local, tree) {
			t.Fatalf("keep plan deletes %s, which holds %s", tree, f.local)
		}
	}
	// The old single folder: only the program's own entries go from it.
	isolateConfigDir(t)
	t.Setenv("DSH_RUNTIME_DIR", "")
	one := dshGoDir()
	for _, n := range []string{"qiao.exe", "dsh-runtime/node.exe", "plugins/a.js", "workspaces/org/x", "account.json", "webview/x"} {
		mustWrite(t, filepath.Join(one, filepath.FromSlash(n)), "x")
	}
	setActiveLayout(singleFolderLayout())
	p := planUninstall(false)
	if len(p.Trees) != 0 {
		t.Fatalf("single folder keep plan has trees %v", p.Trees)
	}
	p.removeNow()
	if got := strings.Join(dirNames(one), ","); got != "account.json,webview,workspaces" {
		t.Fatalf("single folder left %s", got)
	}
}

func TestParseUninstallArgs(t *testing.T) {
	cases := []struct {
		args []string
		ok   bool
		want uninstallOptions
	}{
		{[]string{"qiao.exe"}, false, uninstallOptions{}},
		{[]string{"qiao.exe", "--quiet", "--purge"}, false, uninstallOptions{}},
		{[]string{"qiao.exe", uninstallArg}, true, uninstallOptions{}},
		{[]string{"qiao.exe", uninstallArg, quietArg}, true, uninstallOptions{Quiet: true}},
		{[]string{"qiao.exe", uninstallArg, quietArg, purgeArg}, true, uninstallOptions{Quiet: true, Purge: true}},
		{[]string{"qiao.exe", purgeArg, uninstallArg}, true, uninstallOptions{Purge: true}},
		{[]string{"qiao.exe", uninstallArg, "--Quiet", "-purge"}, true, uninstallOptions{}},
	}
	for _, c := range cases {
		got, ok := parseUninstallArgs(c.args)
		if ok != c.ok || got != c.want {
			t.Errorf("%v: got %+v %v, want %+v %v", c.args, got, ok, c.want, c.ok)
		}
	}
	exe := `C:\Users\张 三\AppData\Local\Programs\Qiao\qiao.exe`
	if got := quotedQuietUninstallCmd(exe); got != `"`+exe+`" --uninstall --quiet` {
		t.Fatalf("quiet uninstall string %q", got)
	}
	if o, ok := parseUninstallArgs([]string{exe, uninstallArg, quietArg}); !ok || !o.Quiet || o.Purge {
		t.Fatal("QuietUninstallString must keep the data")
	}
}

// A second qiao.exe hands its args to the running client: --uninstall (or
// the cleanup process, or a login start) must never open its main window.
func TestSecondLaunchOpensWindow(t *testing.T) {
	for _, args := range [][]string{
		{`C:\Qiao\qiao.exe`, uninstallArg},
		{`C:\Qiao\qiao.exe`, uninstallArg, quietArg, purgeArg},
		{uninstallArg},
		{`C:\Temp\qiao-uninstall-1.exe`, finishUninstallArg, `C:\Temp\x.json`},
		{`C:\Qiao\qiao.exe`, backgroundArg},
	} {
		if secondLaunchOpensWindow(args) {
			t.Errorf("%v opens the window", args)
		}
	}
	for _, args := range [][]string{nil, {`C:\Qiao\qiao.exe`}, {`C:\Qiao\qiao.exe`, "qiao://open"}} {
		if !secondLaunchOpensWindow(args) {
			t.Errorf("%v does not open the window", args)
		}
	}
}

// The uninstall process has its own single-instance lock and is dispatched
// in Run before the client's Wails app (and its app.qiao.community lock) exists.
func TestRunDispatchesUninstallBeforeClient(t *testing.T) {
	src, err := os.ReadFile("app.go")
	if err != nil {
		t.Fatal(err)
	}
	s := string(src)
	dispatch := strings.Index(s, "parseUninstallArgs(os.Args)")
	client := strings.Index(s, "application.New(")
	if dispatch < 0 || client < 0 || dispatch > client {
		t.Fatal("Run must hand --uninstall to runUninstall before the client's application.New")
	}
	if !strings.Contains(s, "secondLaunchOpensWindow(d.Args)") {
		t.Fatal("the client's OnSecondInstanceLaunch must go through secondLaunchOpensWindow")
	}
	if uninstallerID == appID {
		t.Fatal("the uninstall window must not share the client's single-instance ID")
	}
	win, err := os.ReadFile("uninstall_window.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(win), "UniqueID: uninstallerID") || !strings.Contains(string(win), "WebviewUserDataPath: scratch") {
		t.Fatal("the uninstall window must use its own lock and WebView2 folder")
	}
}

func TestUninstallerModel(t *testing.T) {
	m := newUninstallerModel("0.1.90", false)
	if v := m.view(); v.Phase != uninstallerConfirm || v.Purge || v.Version != "0.1.90" {
		t.Fatalf("start %+v", v)
	}
	if !m.begin(true) || !m.busy() || m.view().Phase != uninstallerRunning || !m.view().Purge {
		t.Fatalf("begin %+v", m.view())
	}
	if m.begin(false) {
		t.Fatal("double click started a second removal")
	}
	m.finished("没有卸载干净：x")
	if v := m.view(); v.Phase != uninstallerFailed || v.Error == "" || m.busy() {
		t.Fatalf("failed %+v", v)
	}
	if !m.begin(false) || m.view().Error != "" || m.view().Purge {
		t.Fatalf("retry %+v", m.view())
	}
	m.finished("")
	if m.view().Phase != uninstallerDone || m.begin(false) {
		t.Fatalf("done %+v", m.view())
	}
	if !newUninstallerModel("", true).view().Purge {
		t.Fatal("--purge ticks the box")
	}
}

func TestUninstallPurgeData(t *testing.T) {
	for data, want := range map[any]bool{true: true, false: false, "purge": true, "": false, nil: false} {
		if got := uninstallPurgeData(data); got != want {
			t.Errorf("%#v: %v", data, got)
		}
	}
	if !uninstallPurgeData([]any{true}) || uninstallPurgeData([]any{}) || !uninstallPurgeData(map[string]any{"purge": true}) {
		t.Fatal("wrapped data")
	}
}

func TestUninstallErrorText(t *testing.T) {
	if got := uninstallErrorText(uiZH, errUninstallRunning); got != uiZH.UninstallRunning {
		t.Fatalf("running: %q", got)
	}
	if got := uninstallErrorText(uiZH, errors.New("Access is denied.")); !strings.Contains(got, "Access is denied.") {
		t.Fatalf("other: %q", got)
	}
	for _, ui := range []uiText{uiZH, uiEN} {
		if ui.UninstallRunning == "" || !strings.Contains(ui.UninstallFailed, "%v") {
			t.Fatal("uninstall copy missing")
		}
	}
}

// The page: only the title, the checkbox, two buttons and the progress
// line; the checkbox starts unticked.
func TestUninstallPage(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "frontend", "uninstall.html"))
	if err != nil {
		t.Fatal(err)
	}
	page := string(b)
	for _, want := range []string{"卸载 Qiao", "同时删除本机的聊天记录、登录信息和设置", `go: "卸载"`, `cancel: "取消"`, "正在卸载…", "已卸载",
		`href="/welcome.css"`, "fillBrand", "mountCaption", uninstallerStateEvent, uninstallerReadyEvent, uninstallGoEvent, uninstallCancelEvent, installerThemeEvent} {
		if !strings.Contains(page, want) {
			t.Errorf("page lacks %q", want)
		}
	}
	if strings.Contains(page, `type="checkbox" checked`) || strings.Contains(page, `aria-checked="true"`) || strings.Contains(page, "slogan\" id=\"slogan") {
		t.Error("checkbox must start unticked; no slogan line")
	}
	main, err := os.ReadFile(filepath.Join("..", "..", "main.go"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(main), "//go:embed frontend/uninstall.html") {
		t.Error("main.go does not embed uninstall.html")
	}
}

// What an uninstall that kept the data leaves (layout.json phase done,
// Uninstalled; no registry) makes the next qiao.exe a first install, which
// keeps the data folders where they are.
func TestReinstallAfterKeepingData(t *testing.T) {
	st := &layoutState{Phase: phaseDone, From: `C:\Users\a\AppData\Roaming\Qiao`, Install: `D:\软件\Qiao`, Local: `C:\Users\a\AppData\Local\Qiao`,
		Kept: map[string]string{"workspaces": `C:\Users\a\AppData\Roaming\Qiao\workspaces`}, Uninstalled: true}
	in := layoutInputs{Roaming: `C:\Users\a\AppData\Roaming\Qiao`, LocalDefault: `C:\Users\a\AppData\Local\Qiao`,
		InstallDefault: `C:\Users\a\AppData\Local\Programs\Qiao`, State: st, Legacy: true}
	if !firstInstallFor(in, "") {
		t.Fatal("not a first install after a data-keeping uninstall")
	}
	if firstInstallFor(in, "0.1.90") {
		t.Fatal("an installed version is not a first install")
	}
	reg := in
	reg.RegInstall = `D:\软件\Qiao`
	if firstInstallFor(reg, "") {
		t.Fatal("InstallDir set is not a first install")
	}
	if !staleInstallDir(reg, false, "") {
		t.Fatal("an InstallDir left by the uninstall is stale")
	}
	done := *st
	done.Uninstalled = false
	in.State = &done
	if firstInstallFor(in, "") {
		t.Fatal("a normal install is not a first install")
	}
	// Unchanged: no layout.json and no old install.
	if !firstInstallFor(layoutInputs{}, "") || firstInstallFor(layoutInputs{Legacy: true}, "") {
		t.Fatal("first install without layout.json changed")
	}

	in.State = st
	l := resolveLayout(in)
	if l.Local != st.Local || !reflect.DeepEqual(l.Kept, st.Kept) || l.Install != st.Install {
		t.Fatalf("layout after uninstall %+v", l)
	}
	next := firstInstallState(l, `E:\Qiao`)
	if next.Uninstalled || next.Phase != phaseDone || next.Install != `E:\Qiao` || next.Local != st.Local || !reflect.DeepEqual(next.Kept, st.Kept) {
		t.Fatalf("first install state %+v", next)
	}
	next.Kept["workspaces"] = "x"
	if l.Kept["workspaces"] == "x" {
		t.Fatal("Kept shared with the layout")
	}
	if s := firstInstallState(dirLayout{Install: "a", Local: "b", Roaming: "c"}, `E:\Qiao`); s.Kept != nil || s.Local != "b" {
		t.Fatalf("fresh first install state %+v", s)
	}
}

func TestCleanOldUninstallWebviews(t *testing.T) {
	dir := t.TempDir()
	old := filepath.Join(dir, uninstallWebviewPrefix+"1")
	young := filepath.Join(dir, uninstallWebviewPrefix+"2")
	mustWrite(t, filepath.Join(old, "EBWebView", "x"), "x")
	mustWrite(t, filepath.Join(young, "EBWebView", "x"), "x")
	past := time.Now().Add(-2 * uninstallCopyAge)
	if err := os.Chtimes(old, past, past); err != nil {
		t.Fatal(err)
	}
	cleanOldUninstallCopies(dir, time.Now())
	if pathExists(old) || !pathExists(young) {
		t.Fatalf("old %v young %v", pathExists(old), pathExists(young))
	}
}

// The trampoline qiao.exe a migration left in %APPDATA%\Qiao (and its
// .old-* copies) is the program's: it goes without purge too, and nothing
// else in that folder does.
func TestUninstallKeepRemovesOldTrampoline(t *testing.T) {
	f := newUninstallFixture(t, false)
	mustWrite(t, filepath.Join(f.roaming, "qiao.exe.notes.txt"), "x")
	p := planUninstall(false)
	want := []string{filepath.Join(f.roaming, "qiao.exe"), filepath.Join(f.roaming, "qiao.exe.old-20261130")}
	if !reflect.DeepEqual(p.OldExes, want) {
		t.Fatalf("old exes %v, want %v", p.OldExes, want)
	}
	if full := planUninstall(true); len(full.OldExes) != 0 {
		t.Fatalf("purge removes the old folder as a tree, not by name: %v", full.OldExes)
	}
	// What the cleanup process carries out: the same, through the JSON file.
	path := filepath.Join(t.TempDir(), "plan.json")
	if err := writeUninstallPlan(path, p); err != nil {
		t.Fatal(err)
	}
	back, err := readUninstallPlan(path)
	if err != nil {
		t.Fatal(err)
	}
	s := back.sanitized(protectedDirs())
	if !reflect.DeepEqual(s.OldExes, want) {
		t.Fatalf("sanitized old exes %v", s.OldExes)
	}
	s.removeNow()
	for _, e := range want {
		if pathExists(e) {
			t.Fatalf("%s kept", e)
		}
	}
	if got := strings.Join(dirNames(f.roaming), ","); got != "account.json,install-id,layout.json,qiao.exe.notes.txt,shell-prefs.json,window.json" {
		t.Fatalf("roaming left %s", got)
	}
	if len(s.remaining()) != 0 {
		t.Fatalf("remaining %v", s.remaining())
	}
	// A plan file naming anything else is not followed.
	bad := uninstallPlan{OldExes: []string{
		filepath.Join(f.roaming, "account.json"), filepath.Join(f.local, "qiao.exe"), "qiao.exe",
		filepath.Join(f.roaming, "workspaces", "qiao.exe"),
	}}
	if got := bad.sanitized(protectedDirs()).OldExes; len(got) != 0 {
		t.Fatalf("sanitized kept %v", got)
	}
	// Never a folder of that name.
	dir := filepath.Join(f.roaming, "qiao.exe.old")
	mustWrite(t, filepath.Join(dir, "x"), "x")
	uninstallPlan{OldExes: []string{dir}}.removeNow()
	if !pathExists(filepath.Join(dir, "x")) {
		t.Fatal("removed a folder")
	}
}

// external-browser.json in the install folder is only the status the client
// writes for the extensions page at every dsh start: the switch itself is
// shell-prefs.json in %APPDATA%\Qiao, which a data-keeping uninstall keeps.
// Deleting the status file keeps the choice.
func TestUninstallKeepsExternalBrowserChoice(t *testing.T) {
	isolateShellPrefs(t)
	t.Setenv("QIAO_BSK_DIR", filepath.Join(t.TempDir(), "bsk"))
	t.Setenv("QIAO_BSK_BASE_URL", "file:///nonexistent/bsk")
	old := externalBrowserFile
	externalBrowserFile = filepath.Join(t.TempDir(), "Qiao", "external-browser.json")
	t.Cleanup(func() { externalBrowserFile = old })
	storeShellPref(externalBrowserPref, "on")
	writeExternalBrowserStatus()
	if !readExternalBrowserStatus().On {
		t.Fatal("status not on")
	}
	if !isOwnInstallEntry("external-browser.json") {
		t.Fatal("the status file is an install-folder entry")
	}
	if err := os.RemoveAll(filepath.Dir(externalBrowserFile)); err != nil {
		t.Fatal(err)
	}
	// The reinstalled client's first dsh start.
	if !externalBrowserOn() || !bskWanted() {
		t.Fatal("the choice did not survive")
	}
	externalBrowserEnv()
	if !readExternalBrowserStatus().On {
		t.Fatal("status not written back from the kept choice")
	}
	saved := shellPrefsFile
	shellPrefsFile = ""
	defer func() { shellPrefsFile = saved }()
	if got := shellPrefsPath(); got != filepath.Join(roamingDir(), "shell-prefs.json") {
		t.Fatalf("shell prefs at %s, not in the roaming folder", got)
	}
}

// The window cannot start (WebView2): a Wails fatal error before the user
// chose anything falls back to the native box; later ones do not.
func TestUninstallFallbackDue(t *testing.T) {
	fatal := &application.FatalError{}
	if !uninstallFallbackDue(fatal, uninstallerConfirm) || !uninstallFallbackDue(fmt.Errorf("x: %w", fatal), uninstallerConfirm) {
		t.Fatal("fatal error in confirm")
	}
	for _, phase := range []string{uninstallerRunning, uninstallerDone, uninstallerFailed} {
		if uninstallFallbackDue(fatal, phase) {
			t.Fatalf("fallback during %s", phase)
		}
	}
	if uninstallFallbackDue(errors.New("an event handler failed"), uninstallerConfirm) {
		t.Fatal("fallback on a non-fatal error")
	}
	if uiZH.UninstallFallbackBody != "卸载 Qiao？聊天记录和登录信息会保留。" || uiZH.UninstallTitle != "卸载 Qiao" || uiEN.UninstallFallbackBody == "" {
		t.Fatal("fallback copy")
	}
	src, err := os.ReadFile("uninstall_window.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "uninstallFallbackDue(err, model.view().Phase)") || !strings.Contains(string(src), "uninstallProgram(false)") {
		t.Fatal("the ErrorHandler must fall back to the data-keeping uninstall")
	}
}
