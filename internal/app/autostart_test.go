package app

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestLaunchedInBackground(t *testing.T) {
	cases := []struct {
		args []string
		env  string
		want bool
	}{
		{[]string{`C:\Users\a\AppData\Local\Programs\Qiao\qiao.exe`}, "", false},
		{[]string{`qiao.exe`, backgroundArg}, "", true},
		// A second launch's args may come without argv[0].
		{[]string{backgroundArg}, "", true},
		{[]string{`qiao.exe`, "--background=1"}, "", false},
		{[]string{`qiao.exe`}, "1", true},
		{[]string{`qiao.exe`}, "0", false},
		{nil, "", false},
	}
	for _, c := range cases {
		if got := launchedInBackground(c.args, c.env); got != c.want {
			t.Errorf("launchedInBackground(%q, %q) = %v, want %v", c.args, c.env, got, c.want)
		}
	}
}

func TestBackgroundChildEnv(t *testing.T) {
	defer backgroundNow.Store(false)
	backgroundNow.Store(false)
	if env := backgroundChildEnv([]string{"A=1"}); len(env) != 1 {
		t.Fatalf("not in the background: env = %q", env)
	}
	backgroundNow.Store(true)
	env := backgroundChildEnv([]string{"A=1"})
	if len(env) != 2 || env[1] != backgroundEnv+"=1" {
		t.Fatalf("in the background: env = %q", env)
	}
}

func TestEndBackgroundLaunchEarly(t *testing.T) {
	defer backgroundNow.Store(false)
	t.Setenv(backgroundEnv, "1")
	if !takeBackgroundLaunch() || !backgroundNow.Load() {
		t.Fatal("a background start was not taken as one")
	}
	endBackgroundLaunchEarly()
	if backgroundNow.Load() {
		t.Fatal("still in the background")
	}
	if env := backgroundChildEnv([]string{"A=1"}); len(env) != 1 {
		t.Fatalf("a restart would still start in the background: env = %q", env)
	}
}

func TestAutostartRunCommandQuotes(t *testing.T) {
	cases := map[string]string{
		`C:\Users\a\AppData\Local\Programs\Qiao\qiao.exe`: `"C:\Users\a\AppData\Local\Programs\Qiao\qiao.exe" --background`,
		`D:\My Apps\Qiao\qiao.exe`:                        `"D:\My Apps\Qiao\qiao.exe" --background`,
		`C:\Users\张三\应用\Qiao\qiao.exe`:                    `"C:\Users\张三\应用\Qiao\qiao.exe" --background`,
		// Already quoted: not twice.
		`"D:\Qiao\qiao.exe"`: `"D:\Qiao\qiao.exe" --background`,
	}
	for exe, want := range cases {
		if got := autostartRunCommand(exe); got != want {
			t.Errorf("autostartRunCommand(%q) = %s, want %s", exe, got, want)
		}
	}
}

func TestStartupApprovedDisabled(t *testing.T) {
	cases := []struct {
		data []byte
		want bool
	}{
		{nil, false},
		{[]byte{0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, false},
		{[]byte{0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, false},
		{[]byte{0x03, 0, 0, 0, 0x5c, 0x1f, 0x8a, 0x2d, 0x4b, 0x60, 0xdb, 0x01}, true},
		{[]byte{0x07, 0, 0, 0}, true},
	}
	for _, c := range cases {
		if got := startupApprovedDisabled(c.data); got != c.want {
			t.Errorf("startupApprovedDisabled(% x) = %v, want %v", c.data, got, c.want)
		}
	}
}

func TestWindowsAutostartFacts(t *testing.T) {
	want := autostartRunCommand(`C:\Program Files\Qiao\qiao.exe`)
	disabled := []byte{0x03, 0, 0, 0}
	if f := windowsAutostartFacts("", false, nil, want); f != (autostartFacts{}) {
		t.Errorf("no value: %+v", f)
	}
	// Case differs only: still current.
	if f := windowsAutostartFacts(`"c:\program files\qiao\QIAO.EXE" --background`, true, nil, want); !f.Registered || f.Disabled || !f.Current {
		t.Errorf("case-insensitive path: %+v", f)
	}
	// The exe moved (a migration, another folder picked): not current.
	if f := windowsAutostartFacts(`"C:\Old\qiao.exe" --background`, true, nil, want); f.Current {
		t.Errorf("moved exe counted as current: %+v", f)
	}
	// Without the flag it would open a window at login: not current.
	if f := windowsAutostartFacts(`"C:\Program Files\Qiao\qiao.exe"`, true, nil, want); f.Current {
		t.Errorf("value without --background counted as current: %+v", f)
	}
	if f := windowsAutostartFacts(want, true, disabled, want); !f.Disabled {
		t.Errorf("Task Manager's disabled mark missed: %+v", f)
	}
	// A disabled mark left over with no Run value means nothing.
	if f := windowsAutostartFacts("", false, disabled, want); f.Disabled {
		t.Errorf("leftover mark without a value: %+v", f)
	}
}

func TestPlanAutostart(t *testing.T) {
	none := autostartFacts{}
	good := autostartFacts{Registered: true, Current: true}
	stale := autostartFacts{Registered: true}
	disabled := autostartFacts{Registered: true, Disabled: true, Current: true}
	cases := []struct {
		name string
		pref string
		f    autostartFacts
		want autostartPlan
	}{
		// Default on: new installs and existing users after the update.
		{"first start", "", none, autostartPlan{Register: true, Pref: autostartOn, On: true}},
		{"on, in place", autostartOn, good, autostartPlan{Pref: autostartOn, On: true}},
		{"on, exe moved: repair", autostartOn, stale, autostartPlan{Register: true, Pref: autostartOn, On: true}},
		{"never set, stale value: repair", "", stale, autostartPlan{Register: true, Pref: autostartOn, On: true}},
		// Task Manager / Login Items switched it off: shown off, not re-enabled.
		{"on, disabled outside", autostartOn, disabled, autostartPlan{Pref: autostartSystemOff}},
		{"never set, disabled outside", "", disabled, autostartPlan{Pref: autostartSystemOff}},
		// The entry Qiao made was removed (a cleanup tool, macOS Login Items).
		{"on, removed outside", autostartOn, none, autostartPlan{Pref: autostartSystemOff}},
		{"system-off stays off", autostartSystemOff, disabled, autostartPlan{Pref: autostartSystemOff}},
		{"system-off, still removed", autostartSystemOff, none, autostartPlan{Pref: autostartSystemOff}},
		// Turned back on in Task Manager: follow it, repairing the path.
		{"system-off, enabled again", autostartSystemOff, good, autostartPlan{Pref: autostartOn, On: true}},
		{"system-off, enabled again, moved", autostartSystemOff, stale, autostartPlan{Register: true, Pref: autostartOn, On: true}},
		// Off in Qiao: the entry goes.
		{"off, entry there", autostartOff, good, autostartPlan{Unregister: true, Pref: autostartOff}},
		{"off, nothing there", autostartOff, none, autostartPlan{Pref: autostartOff}},
		{"off, disabled entry there", autostartOff, disabled, autostartPlan{Unregister: true, Pref: autostartOff}},
	}
	for _, c := range cases {
		if got := planAutostart(c.pref, c.f); got != c.want {
			t.Errorf("%s: planAutostart(%q, %+v) = %+v, want %+v", c.name, c.pref, c.f, got, c.want)
		}
	}
}

func TestLaunchWindowPlan(t *testing.T) {
	cases := []struct {
		background, signedIn, demo bool
		want                       launchShow
	}{
		{false, true, false, launchShowQuiet},
		{false, false, false, launchShowNow},
		{false, true, true, launchShowNow},
		// Background: nothing, signed in or not (an expired sign-in waits
		// in the tray for the user to open Qiao).
		{true, true, false, launchShowNothing},
		{true, false, false, launchShowNothing},
		{true, true, true, launchShowNothing},
	}
	for _, c := range cases {
		if got := launchWindowPlan(c.background, c.signedIn, c.demo); got != c.want {
			t.Errorf("launchWindowPlan(%v, %v, %v) = %v, want %v", c.background, c.signedIn, c.demo, got, c.want)
		}
	}
}

func TestParseAutostartMessage(t *testing.T) {
	if on, ok := parseAutostartMessage("qiao:autostart:on"); !ok || !on {
		t.Error("on")
	}
	if on, ok := parseAutostartMessage("qiao:autostart:off"); !ok || on {
		t.Error("off")
	}
	for _, m := range []string{"qiao:autostart:", "qiao:autostart:yes", "qiao:autostart", "qiao:sign-out"} {
		if _, ok := parseAutostartMessage(m); ok {
			t.Errorf("%q accepted", m)
		}
	}
}

func TestUninstallRemovesLoginEntry(t *testing.T) {
	want := map[[2]string]bool{
		{autostartRunKey, "Qiao Community"}:      false,
		{autostartApprovedKey, "Qiao Community"}: false,
	}
	for _, v := range uninstallRegistryValues() {
		if _, ok := want[v]; ok {
			want[v] = true
		}
	}
	for v, seen := range want {
		if !seen {
			t.Errorf("uninstall leaves HKCU\\%s\\%s", v[0], v[1])
		}
	}
	if autostartRunKey != `Software\Microsoft\Windows\CurrentVersion\Run` {
		t.Errorf("Run key = %s", autostartRunKey)
	}
}

// fakeAutostart is a login entry in memory.
type fakeAutostart struct {
	f        autostartFacts
	approval bool // register leaves it waiting for approval (macOS)
	fail     error
	calls    []string
}

func (b *fakeAutostart) available() bool                { return true }
func (b *fakeAutostart) facts() (autostartFacts, error) { return b.f, nil }
func (b *fakeAutostart) register() error {
	b.calls = append(b.calls, "register")
	if b.fail != nil {
		return b.fail
	}
	b.f = autostartFacts{Registered: true, Current: true, Disabled: b.approval}
	return nil
}
func (b *fakeAutostart) needsApproval() { b.calls = append(b.calls, "approval") }
func (b *fakeAutostart) unregister() error {
	b.calls = append(b.calls, "unregister")
	b.f = autostartFacts{}
	return nil
}

func isolateAutostart(t *testing.T, b *fakeAutostart) {
	t.Helper()
	isolateShellPrefs(t)
	oldFile, oldBackend := autostartStatusFile, testAutostartBackend
	autostartStatusFile = filepath.Join(t.TempDir(), autostartStatusName)
	testAutostartBackend = b
	t.Cleanup(func() { autostartStatusFile, testAutostartBackend = oldFile, oldBackend })
}

func readAutostartStatus(t *testing.T) autostartStatus {
	t.Helper()
	var s autostartStatus
	b, err := os.ReadFile(autostartStatusPath())
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSyncAutostartDefaultOn(t *testing.T) {
	b := &fakeAutostart{}
	isolateAutostart(t, b)
	syncAutostart(false)
	if !b.f.Registered || cachedShellPref(shellPrefAutostart) != autostartOn {
		t.Fatalf("default on: facts %+v, pref %q", b.f, cachedShellPref(shellPrefAutostart))
	}
	if s := readAutostartStatus(t); !s.Available || !s.Enabled {
		t.Fatalf("status %+v", s)
	}
	// Next start: nothing to do.
	b.calls = nil
	syncAutostart(false)
	if len(b.calls) != 0 {
		t.Fatalf("second start touched the entry: %v", b.calls)
	}
	// Switched off in Task Manager: shown off, left alone.
	b.f.Disabled = true
	syncAutostart(false)
	if len(b.calls) != 0 || cachedShellPref(shellPrefAutostart) != autostartSystemOff {
		t.Fatalf("disabled outside: calls %v, pref %q", b.calls, cachedShellPref(shellPrefAutostart))
	}
	if s := readAutostartStatus(t); s.Enabled {
		t.Fatalf("disabled outside shown on: %+v", s)
	}
	// Turned on in Qiao's settings: the disabled mark goes with register.
	setAutostart(true)
	if b.f.Disabled || cachedShellPref(shellPrefAutostart) != autostartOn || !readAutostartStatus(t).Enabled {
		t.Fatalf("turned on: facts %+v, pref %q", b.f, cachedShellPref(shellPrefAutostart))
	}
	setAutostart(false)
	if b.f.Registered || cachedShellPref(shellPrefAutostart) != autostartOff || readAutostartStatus(t).Enabled {
		t.Fatalf("turned off: facts %+v, pref %q", b.f, cachedShellPref(shellPrefAutostart))
	}
	// Off stays off across starts.
	b.calls = nil
	syncAutostart(false)
	if len(b.calls) != 0 || b.f.Registered {
		t.Fatalf("off: calls %v", b.calls)
	}
}

func TestSyncAutostartRegisterFails(t *testing.T) {
	b := &fakeAutostart{fail: errors.New("access denied")}
	isolateAutostart(t, b)
	syncAutostart(false)
	// Not recorded: the next start tries again under the default.
	if p := cachedShellPref(shellPrefAutostart); p != "" {
		t.Fatalf("pref %q after a failed register", p)
	}
	if s := readAutostartStatus(t); !s.Available || s.Enabled {
		t.Fatalf("status %+v", s)
	}
}

func TestSyncAutostartWaitingForApproval(t *testing.T) {
	b := &fakeAutostart{approval: true}
	isolateAutostart(t, b)
	syncAutostart(false)
	if p := cachedShellPref(shellPrefAutostart); p != autostartSystemOff {
		t.Fatalf("pref %q", p)
	}
	if readAutostartStatus(t).Enabled {
		t.Fatal("shown on while macOS waits for approval")
	}
	setAutostart(true)
	if p := cachedShellPref(shellPrefAutostart); p != autostartSystemOff || readAutostartStatus(t).Enabled {
		t.Fatalf("turned on but waiting: pref %q", p)
	}
}
