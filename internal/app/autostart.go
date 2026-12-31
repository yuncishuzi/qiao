package app

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Start at login, in the background (2026-12-01). A cold start after boot
// took ~30 s on a Windows box (warm ~6 s), and Qiao is resident anyway (Bots
// work in the background): it now starts at login with no window, tray icon
// only, unless the user turns 「开机时在后台启动」 off (设置 → 通用). Default on,
// for new installs and for existing users after this update.
//
//   - Windows: HKCU\…\CurrentVersion\Run value "Qiao" =
//     "<installDir>\qiao.exe" --background (autostart_windows.go). Task
//     Manager's Startup tab disables it in StartupApproved\Run, which Qiao
//     reads and respects.
//   - macOS 13+: SMAppService.mainApp (autostart_darwin.go). It cannot pass
//     arguments; a login launch is told apart by the open-application Apple
//     event (keyAELaunchedAsLogInItem).
//
// The setting is shell-prefs.json "autostart" (the page's localStorage does
// not last). The page reads the current state from autostartStatusPath(),
// written by the shell, through dsh-qiao-account (GET /qiao-account/v1/autostart),
// and changes it with the message qiao:autostart:on / qiao:autostart:off.

const (
	// backgroundArg is what the login entry starts Qiao with.
	backgroundArg = "--background"
	// backgroundEnv carries a background launch over a restart the shell
	// makes itself (an update installed at launch, the layout migration),
	// while no window has been shown yet. Read once and cleared, so dsh and
	// later restarts do not inherit it.
	backgroundEnv = "QIAO_BACKGROUND"

	shellPrefAutostart = "autostart"

	// Values of shellPrefAutostart. Unset means the default: on.
	autostartOn  = "on"
	autostartOff = "off" // turned off in Qiao's settings
	// autostartSystemOff: turned off outside Qiao (Task Manager's Startup
	// tab, macOS Login Items, a cleanup tool removing the entry). Shown as
	// off; never turned back on silently, but followed if the user turns it
	// back on there.
	autostartSystemOff = "system-off"

	autostartStatusName = "autostart.json"

	autostartMessagePrefix = "qiao:autostart:"
)

// launchedInBackground reports a start that should show no window.
func launchedInBackground(args []string, env string) bool {
	if env == "1" {
		return true
	}
	// argv[0] is never backgroundArg; a second launch's args may come
	// with or without it.
	for _, a := range args {
		if a == backgroundArg {
			return true
		}
	}
	return false
}

// backgroundNow is true from a background launch until the user first asks
// for a window (shellWindows.leaveBackground). A restart the shell makes
// meanwhile passes it on (backgroundChildEnv).
var backgroundNow atomic.Bool

// takeBackgroundLaunch reads (and clears) the background flags of this start.
func takeBackgroundLaunch() bool {
	bg := launchedInBackground(os.Args, os.Getenv(backgroundEnv))
	_ = os.Unsetenv(backgroundEnv)
	backgroundNow.Store(bg)
	return bg
}

// endBackgroundLaunchEarly makes a background launch an ordinary one before
// any window exists (the user went through the WebView2 install boxes and
// expects Qiao's window): no quiet update installs or deferred offers, and
// restarts are not passed on as background ones. backgroundLeft stays open;
// its readers check backgroundNow first.
func endBackgroundLaunchEarly() {
	if backgroundNow.Swap(false) {
		log.Printf("background launch: ended before any window (WebView2 install)")
	}
}

// backgroundChildEnv adds backgroundEnv to the environment of a client this
// one starts in its place, while it is still in the background.
func backgroundChildEnv(env []string) []string {
	if !backgroundNow.Load() {
		return env
	}
	return append(env, backgroundEnv+"=1")
}

// launchShow is what the launch puts on screen first.
type launchShow int

const (
	launchShowNow     launchShow = iota // the welcome window at once
	launchShowQuiet                     // after welcomeQuietStart, unless the main window beat it
	launchShowNothing                   // background: tray only until the user asks
)

// launchWindowPlan decides launchShow. Anything that later needs the user
// (sign-in, an offer, recover, an error) calls showPrep, which a background
// launch keeps hidden until the user opens Qiao.
func launchWindowPlan(background, signedIn, demo bool) launchShow {
	switch {
	case background:
		return launchShowNothing
	case signedIn && !demo:
		return launchShowQuiet
	default:
		return launchShowNow
	}
}

// autostartFacts is what the system says about Qiao's login entry.
type autostartFacts struct {
	// Registered: the entry is there (Windows: the Run value; macOS:
	// enabled or waiting for approval).
	Registered bool
	// Disabled: the entry is there but switched off outside Qiao (Task
	// Manager's StartupApproved; macOS: requires approval).
	Disabled bool
	// Current: the entry starts the installed exe with backgroundArg
	// (always true on macOS).
	Current bool
}

// autostartPlan is what syncAutostart does at a start.
type autostartPlan struct {
	Register   bool   // write (or repair) the entry
	Unregister bool   // remove the entry
	Pref       string // the shellPrefAutostart value from now on
	On         bool   // what the setting shows
}

// planAutostart decides from the stored setting and the system's state.
func planAutostart(pref string, f autostartFacts) autostartPlan {
	switch pref {
	case autostartOff:
		return autostartPlan{Unregister: f.Registered, Pref: autostartOff}
	case autostartSystemOff:
		if f.Registered && !f.Disabled {
			// Turned back on outside Qiao: follow it.
			return autostartPlan{Register: !f.Current, Pref: autostartOn, On: true}
		}
		return autostartPlan{Pref: autostartSystemOff}
	}
	// On, or never set (default on).
	if f.Registered && f.Disabled {
		return autostartPlan{Pref: autostartSystemOff}
	}
	if pref == autostartOn && !f.Registered {
		// Qiao made the entry before and someone removed it.
		return autostartPlan{Pref: autostartSystemOff}
	}
	return autostartPlan{Register: !f.Registered || !f.Current, Pref: autostartOn, On: true}
}

// autostartStatus is autostart.json, for the settings row.
type autostartStatus struct {
	Available bool `json:"available"`
	Enabled   bool `json:"enabled"`
}

// autostartStatusFile overrides autostartStatusPath (tests).
var autostartStatusFile string

func autostartStatusPath() string {
	if autostartStatusFile != "" {
		return autostartStatusFile
	}
	return filepath.Join(localDataDir(), autostartStatusName)
}

func writeAutostartStatus(s autostartStatus) {
	b, err := json.Marshal(s)
	if err == nil {
		err = os.MkdirAll(filepath.Dir(autostartStatusPath()), 0o755)
	}
	if err == nil {
		err = writeFileAtomic(autostartStatusPath(), string(b), 0o600)
	}
	if err != nil {
		log.Printf("autostart: %v", err)
	}
}

// autostartMu keeps the start's sync and a toggle from the page apart.
var autostartMu sync.Mutex

// autostartBackend is the platform's login entry (autostart_*.go).
type autostartBackend interface {
	// available: this build and system can have a login entry.
	available() bool
	facts() (autostartFacts, error)
	// register writes the entry, clearing a disabled mark (the user turned
	// it on in Qiao).
	register() error
	unregister() error
	// needsApproval: register took, but the system waits for the user
	// (macOS: opens System Settings → Login Items).
	needsApproval()
}

// testAutostartBackend replaces the platform's in tests.
var testAutostartBackend autostartBackend

func currentAutostartBackend() autostartBackend {
	if testAutostartBackend != nil {
		return testAutostartBackend
	}
	return autostartPlatform()
}

// syncAutostart runs at every start: the login entry follows the setting,
// pointing at the exe installed now; a switch-off outside Qiao is taken over
// into the setting. firstInstall: the Windows first install (firstInstallPref).
func syncAutostart(firstInstall bool) {
	autostartMu.Lock()
	defer autostartMu.Unlock()
	b := currentAutostartBackend()
	if b == nil || !b.available() {
		writeAutostartStatus(autostartStatus{})
		return
	}
	f, err := b.facts()
	if err != nil {
		log.Printf("autostart: %v", err)
		writeAutostartStatus(autostartStatus{})
		return
	}
	pref := firstInstallPref(cachedShellPref(shellPrefAutostart), firstInstall)
	p := planAutostart(pref, f)
	on := p.On
	switch {
	case p.Register:
		if err := b.register(); err != nil {
			log.Printf("autostart: register: %v", err)
			// Not recorded as on: a later start tries again (still default).
			writeAutostartStatus(autostartStatus{Available: true})
			return
		}
		// macOS may hold it for approval: read back what took.
		if after, err := b.facts(); err == nil && after.Registered && after.Disabled {
			p.Pref, on = autostartSystemOff, false
		}
		log.Printf("autostart: login entry written (was registered=%v current=%v)", f.Registered, f.Current)
	case p.Unregister:
		if err := b.unregister(); err != nil {
			log.Printf("autostart: unregister: %v", err)
		}
	}
	if p.Pref != pref {
		if pref == autostartOn && p.Pref == autostartSystemOff {
			log.Printf("autostart: switched off outside Qiao; leaving it off")
		}
		storeShellPref(shellPrefAutostart, p.Pref)
	}
	writeAutostartStatus(autostartStatus{Available: true, Enabled: on})
}

// setAutostart is the settings switch.
func setAutostart(on bool) {
	autostartMu.Lock()
	defer autostartMu.Unlock()
	b := currentAutostartBackend()
	if b == nil || !b.available() {
		return
	}
	enabledNow := func() bool {
		f, err := b.facts()
		return err == nil && f.Registered && !f.Disabled
	}
	if on {
		if err := b.register(); err != nil {
			log.Printf("autostart: register: %v", err)
			writeAutostartStatus(autostartStatus{Available: true, Enabled: enabledNow()})
			return
		}
		if enabledNow() {
			storeShellPref(shellPrefAutostart, autostartOn)
			writeAutostartStatus(autostartStatus{Available: true, Enabled: true})
			log.Printf("autostart: turned on")
			return
		}
		// macOS: waiting for the user in System Settings → Login Items.
		b.needsApproval()
		storeShellPref(shellPrefAutostart, autostartSystemOff)
		writeAutostartStatus(autostartStatus{Available: true, Enabled: false})
		return
	}
	if err := b.unregister(); err != nil {
		log.Printf("autostart: unregister: %v", err)
		writeAutostartStatus(autostartStatus{Available: true, Enabled: enabledNow()})
		return
	}
	storeShellPref(shellPrefAutostart, autostartOff)
	writeAutostartStatus(autostartStatus{Available: true, Enabled: false})
	log.Printf("autostart: turned off")
}

// parseAutostartMessage reads qiao:autostart:on|off from the settings row.
func parseAutostartMessage(message string) (on, ok bool) {
	v, found := strings.CutPrefix(message, autostartMessagePrefix)
	if !found {
		return false, false
	}
	switch v {
	case "on":
		return true, true
	case "off":
		return false, true
	}
	return false, false
}

// macLaunchVerdictWait bounds how long a macOS start that may be a login
// launch stays hidden waiting for the launch event; then it shows as usual.
const macLaunchVerdictWait = 5 * time.Second

// loginLaunchPossible: macOS with Qiao's login item on, where a start may be
// the login one (watchLaunchVerdict tells).
func loginLaunchPossible() bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	b := currentAutostartBackend()
	if b == nil || !b.available() {
		return false
	}
	f, err := b.facts()
	return err == nil && f.Registered && !f.Disabled
}

// holdForLaunchVerdict keeps a macOS start hidden until the launch event says
// whether it is the login launch; an ordinary one (or no answer within
// macLaunchVerdictWait) then shows what it would have shown.
//
// afterStart runs its argument once the app has started: the wait counts
// from there, not from before app.Run (a slow start would otherwise use it up).
func holdForLaunchVerdict(ui *shellWindows, show launchShow, afterStart func(func())) {
	var settled atomic.Bool
	settle := func(login bool, why string) {
		if !settled.CompareAndSwap(false, true) {
			return
		}
		if login {
			log.Printf("background launch: macOS started Qiao as a login item; tray only until the user opens it")
			return
		}
		log.Printf("launch: %s", why)
		ui.resumeLaunch(show)
	}
	if !watchLaunchVerdict(func(login, known bool) {
		why := "an ordinary launch"
		if !known {
			why = "no launch event; treated as an ordinary launch"
		}
		settle(login, why)
	}) {
		settle(false, "no launch event on this system")
		return
	}
	afterStart(func() {
		time.AfterFunc(macLaunchVerdictWait, func() { settle(false, "the launch event did not come") })
	})
}

// macLoginItemAllowed: the copy of Qiao a login item may point at. Not one
// run from a disk image or another volume (/Volumes/…), from App
// Translocation (a quarantined app opened where it was downloaded, whose
// path changes every launch), from a source tree, or with
// DSH_SKIP_SELF_INSTALL set.
func macLoginItemAllowed(bundle string, inSourceTree bool, skipEnv string) bool {
	switch {
	case bundle == "", inSourceTree, strings.TrimSpace(skipEnv) != "":
		return false
	case strings.HasPrefix(bundle, "/Volumes/"), strings.Contains(bundle, "/AppTranslocation/"):
		return false
	}
	return true
}

// firstInstallPref is the stored setting as a first install reads it: an
// "on" left from an earlier install counts as unset (default on), or a Run
// value the uninstall removed would read as switched off outside Qiao.
func firstInstallPref(pref string, firstInstall bool) string {
	if firstInstall && pref == autostartOn {
		return ""
	}
	return pref
}
