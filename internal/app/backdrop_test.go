package app

import (
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestChooseBackdrop(t *testing.T) {
	cases := []struct {
		env   string
		build int
		want  backdropKind
	}{
		{"", 26100, backdropAcrylic},
		{"acrylic", 22621, backdropAcrylic},
		{" Mica ", 22631, backdropMica},
		{"none", 26100, backdropNone},
		{"off", 26100, backdropNone},
		{"solid", 26100, backdropNone},
		{"bogus", 26100, backdropAcrylic},
		// Windows 11 21H2 and Windows 10: no DWMWA_SYSTEMBACKDROP_TYPE, keep the solid window.
		{"", 22000, backdropNone},
		{"mica", 22000, backdropNone},
		{"", 19045, backdropNone},
		{"", 0, backdropNone},
	}
	for _, c := range cases {
		got, why := chooseBackdrop(c.env, c.build)
		if got != c.want {
			t.Errorf("chooseBackdrop(%q, %d) = %q (%s), want %q", c.env, c.build, got, why, c.want)
		}
		if why == "" {
			t.Errorf("chooseBackdrop(%q, %d): empty reason", c.env, c.build)
		}
	}
}

func TestParseBackdropTint(t *testing.T) {
	cases := []struct {
		in   string
		want backdropTint
		ok   bool
	}{
		{"", backdropTint{}, false},
		{"0.5", backdropTint{light: 0.5, dark: 0.5}, true},
		{" 0.55 , 0.8 ", backdropTint{light: 0.55, dark: 0.8}, true},
		{"1,0", backdropTint{light: 1, dark: 0}, true},
		{"0.9,0.92,0.97", backdropTint{light: 0.9, dark: 0.92, inactiveLight: 0.97, inactiveDark: 0.97, hasInactive: true}, true},
		{"0.9,0.92,0.96,0.98", backdropTint{light: 0.9, dark: 0.92, inactiveLight: 0.96, inactiveDark: 0.98, hasInactive: true}, true},
		{"1.2", backdropTint{}, false},
		{"-0.1", backdropTint{}, false},
		{"a", backdropTint{}, false},
		{"0.1,0.2,0.3,0.4,0.5", backdropTint{}, false},
	}
	for _, c := range cases {
		got, ok := parseBackdropTint(c.in)
		if ok != c.ok || (ok && got != c.want) {
			t.Errorf("parseBackdropTint(%q) = %+v,%v want %+v,%v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestBackdropInitJS(t *testing.T) {
	if js := backdropInitJS(backdropNone, true, ""); js != "" {
		t.Fatalf("no backdrop should give no script, got %q", js)
	}
	js := backdropInitJS(backdropAcrylic, true, "")
	for _, want := range []string{`KIND = "acrylic"`, "on = true", "inactive = false", "data-qiao-backdrop", "data-qiao-inactive", "window.__qiaoBackdrop = function(next, idle)", "window.top !== window", "data-qiao-solid", "requestAnimationFrame", "}, 300);"} {
		if !strings.Contains(js, want) {
			t.Errorf("init script lacks %q", want)
		}
	}
	if strings.Contains(js, "--qiao-backdrop-alpha") {
		t.Errorf("no tint env should not set tint vars")
	}
	off := backdropInitJS(backdropMica, false, "0.4,0.6")
	for _, want := range []string{`KIND = "mica"`, "on = false", `"--qiao-backdrop-alpha-light", "0.4"`, `"--qiao-backdrop-alpha-dark", "0.6"`} {
		if !strings.Contains(off, want) {
			t.Errorf("init script lacks %q", want)
		}
	}
	if strings.Contains(off, "alpha-light-inactive") {
		t.Errorf("two tint values should not set the inactive ones")
	}
	four := backdropInitJS(backdropAcrylic, true, "0.9,0.92,0.96,0.98")
	for _, want := range []string{`"--qiao-backdrop-alpha-light-inactive", "0.96"`, `"--qiao-backdrop-alpha-dark-inactive", "0.98"`} {
		if !strings.Contains(four, want) {
			t.Errorf("init script lacks %q", want)
		}
	}
	if got := backdropStateJS(true, false); got != "window.__qiaoBackdrop&&window.__qiaoBackdrop(true,false)" {
		t.Errorf("backdropStateJS(true, false) = %q", got)
	}
}

func TestKeepBackdropInactive(t *testing.T) {
	for env, want := range map[string]bool{"": false, "keep": true, " KEEP ": true, "fallback": false, "solid": false, "x": false} {
		if got := keepBackdropInactive(env); got != want {
			t.Errorf("keepBackdropInactive(%q) = %v, want %v", env, got, want)
		}
	}
}

func TestBackdropPageState(t *testing.T) {
	on := backdropInputs{enabled: true, transparency: true, active: true}
	cases := []struct {
		name         string
		in           backdropInputs
		on, inactive bool
	}{
		{"active, all on", on, true, false},
		{"inactive", backdropInputs{enabled: true, transparency: true}, false, false},
		{"inactive, keep", backdropInputs{enabled: true, transparency: true, keepInactive: true}, true, true},
		{"battery", backdropInputs{enabled: true, transparency: true, active: true, battery: true}, false, false},
		{"battery, keep, inactive", backdropInputs{enabled: true, transparency: true, battery: true, keepInactive: true}, false, false},
		{"setting off", backdropInputs{transparency: true, active: true}, false, false},
		{"transparency off", backdropInputs{enabled: true, active: true}, false, false},
		{"transparency off, keep, inactive", backdropInputs{enabled: true, keepInactive: true}, false, false},
		{"active, keep", backdropInputs{enabled: true, transparency: true, active: true, keepInactive: true}, true, false},
	}
	for _, c := range cases {
		gotOn, gotInactive := backdropPageState(c.in)
		if gotOn != c.on || gotInactive != c.inactive {
			t.Errorf("%s: backdropPageState(%+v) = %v,%v want %v,%v", c.name, c.in, gotOn, gotInactive, c.on, c.inactive)
		}
	}
}

func TestBatteryPower(t *testing.T) {
	cases := []struct {
		ac, flag uint8
		want     bool
	}{
		{1, 0, false},   // plugged in
		{0, 0, true},    // on battery
		{255, 0, false}, // unknown (some desktops)
		{1, 1, true},    // battery saver on while plugged in
		{0, 1, true},
	}
	for _, c := range cases {
		if got := batteryPower(c.ac, c.flag); got != c.want {
			t.Errorf("batteryPower(%d, %d) = %v, want %v", c.ac, c.flag, got, c.want)
		}
	}
}

func TestBackdropSetting(t *testing.T) {
	for pref, want := range map[string]bool{"": true, "on": true, "off": false, " off ": false, "bogus": true} {
		if got := backdropEnabledFrom(pref); got != want {
			t.Errorf("backdropEnabledFrom(%q) = %v, want %v", pref, got, want)
		}
	}
	cases := []struct {
		msg                  string
		enabled, ok, matched bool
	}{
		{"qiao:backdrop:on", true, true, true},
		{"qiao:backdrop:off", false, true, true},
		{"qiao:backdrop:maybe", false, false, true},
		{"qiao:ui-zoom:110", false, false, false},
	}
	for _, c := range cases {
		enabled, ok, matched := parseBackdropMessage(c.msg)
		if enabled != c.enabled || ok != c.ok || matched != c.matched {
			t.Errorf("parseBackdropMessage(%q) = %v,%v,%v want %v,%v,%v", c.msg, enabled, ok, matched, c.enabled, c.ok, c.matched)
		}
	}
}

func TestHandleBackdropMessageStoresAndNotifies(t *testing.T) {
	old := shellPrefsFile
	shellPrefsFile = filepath.Join(t.TempDir(), "shell-prefs.json")
	t.Cleanup(func() { shellPrefsFile = old; onBackdropSetting(nil) })
	got := make(chan bool, 1)
	onBackdropSetting(func(on bool) { got <- on })
	if !backdropSettingEnabled() {
		t.Fatal("default must be on")
	}
	if handleBackdropMessage("qiao:other") {
		t.Fatal("other messages pass through")
	}
	if !handleBackdropMessage("qiao:backdrop:off") {
		t.Fatal("not handled")
	}
	if on := <-got; on {
		t.Fatal("listener got on for off")
	}
	if backdropSettingEnabled() || cachedShellPref(shellPrefBackdrop) != "off" {
		t.Fatal("off not stored")
	}
	if !handleBackdropMessage("qiao:backdrop:bad") {
		t.Fatal("a bad value is still swallowed")
	}
	if backdropSettingEnabled() {
		t.Fatal("a bad value must not change the setting")
	}
	handleBackdropMessage("qiao:backdrop:on")
	if on := <-got; !on || !backdropSettingEnabled() {
		t.Fatal("on not stored")
	}
}

// The backdrop script never reaches macOS or Linux windows.
func TestHarnessInitJSBackdropOnlyOnWindows(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("depends on the Windows build and settings")
	}
	if strings.Contains(harnessInitJS(), "data-qiao-backdrop") {
		t.Fatal("harnessInitJS has the backdrop script off Windows")
	}
}

// fakeBackdrop records what a backdropSequencer does.
type fakeBackdrop struct {
	mu       sync.Mutex
	in       backdropInputs
	log      []string
	system   bool // what DWM draws
	pending  []func()
	inFlight atomic.Int32
	overlap  atomic.Bool
}

func (f *fakeBackdrop) sequencer() *backdropSequencer {
	return &backdropSequencer{
		systemOn: true,
		read: func() backdropInputs {
			f.mu.Lock()
			defer f.mu.Unlock()
			return f.in
		},
		setSystem: func(on bool) {
			f.mu.Lock()
			f.system = on
			f.log = append(f.log, fmt.Sprintf("system:%v", on))
			f.mu.Unlock()
		},
		sendPage: func(p backdropPage) {
			if f.inFlight.Add(1) > 1 {
				f.overlap.Store(true)
			}
			time.Sleep(50 * time.Microsecond) // ExecJS waits for the UI thread
			f.mu.Lock()
			if p.on && !f.system {
				f.log = append(f.log, "BAD:page-on-without-backdrop")
			}
			f.log = append(f.log, fmt.Sprintf("page:%v,%v", p.on, p.inactive))
			f.mu.Unlock()
			f.inFlight.Add(-1)
		},
		keepActive: func(bool) {},
		after: func(_ time.Duration, fn func()) {
			f.mu.Lock()
			f.pending = append(f.pending, fn)
			f.mu.Unlock()
		},
	}
}

func (f *fakeBackdrop) set(in backdropInputs) {
	f.mu.Lock()
	f.in = in
	f.mu.Unlock()
}

func (f *fakeBackdrop) fireTimers() {
	f.mu.Lock()
	fns := f.pending
	f.pending = nil
	f.mu.Unlock()
	for _, fn := range fns {
		fn()
	}
}

func (f *fakeBackdrop) take() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	l := f.log
	f.log = nil
	return l
}

func TestBackdropSequencerOrder(t *testing.T) {
	active := backdropInputs{enabled: true, transparency: true, active: true}
	f := &fakeBackdrop{system: true, in: active}
	q := f.sequencer()

	q.step(true)
	if got := strings.Join(f.take(), " "); got != "page:true,false" {
		t.Fatalf("first document, active: %s", got)
	}
	// Blur: the page fades first; DWM goes to none only when the timer fires.
	f.set(backdropInputs{enabled: true, transparency: true})
	q.step(false)
	if got := strings.Join(f.take(), " "); got != "page:false,false" {
		t.Fatalf("blur: %s", got)
	}
	f.fireTimers()
	if got := strings.Join(f.take(), " "); got != "system:false" {
		t.Fatalf("after the fade: %s", got)
	}
	// Focus: DWM back on before the page goes translucent.
	f.set(active)
	q.step(false)
	if got := strings.Join(f.take(), " "); got != "system:true page:true,false" {
		t.Fatalf("focus: %s", got)
	}
	// Blur then focus before the timer: the pending switch to none is dropped.
	f.set(backdropInputs{enabled: true, transparency: true})
	q.step(false)
	f.set(active)
	q.step(false)
	f.fireTimers()
	if got := strings.Join(f.take(), " "); got != "page:false,false page:true,false" {
		t.Fatalf("quick blur/focus: %s", got)
	}
	// Nothing changed: nothing sent. A new document is told again.
	q.step(false)
	q.step(true)
	if got := strings.Join(f.take(), " "); got != "page:true,false" {
		t.Fatalf("repeat / new document: %s", got)
	}
}

// Steps from many goroutines (Wails runs each listener in its own) never
// overlap, never show the translucent page without the backdrop, and the
// last one leaves the window in the state the inputs say, not the state of
// whichever event happened to run last.
func TestBackdropSequencerConcurrent(t *testing.T) {
	f := &fakeBackdrop{system: true, in: backdropInputs{enabled: true, transparency: true, active: true}}
	q := f.sequencer()
	var wg sync.WaitGroup
	for i := 0; i < 200; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			f.set(backdropInputs{enabled: true, transparency: true, active: i%2 == 0, battery: i%7 == 0})
			q.step(i%13 == 0)
			if i%5 == 0 {
				f.fireTimers()
			}
		}(i)
	}
	wg.Wait()
	if f.overlap.Load() {
		t.Fatal("two page scripts ran at once")
	}
	for _, l := range f.take() {
		if strings.HasPrefix(l, "BAD") {
			t.Fatal(l)
		}
	}
	// The final real state: inactive. One more step (as the last event would
	// trigger) settles there whatever order the others ran in.
	f.set(backdropInputs{enabled: true, transparency: true})
	q.step(false)
	f.fireTimers()
	q.mu.Lock()
	page, system := q.page, q.systemOn
	q.mu.Unlock()
	if page.on || system {
		t.Fatalf("settled at page=%+v system=%v, want solid with DWM off", page, system)
	}
}
