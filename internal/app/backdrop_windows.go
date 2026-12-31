//go:build windows

package app

import (
	"log"
	"os"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// See backdrop.go for the design.

const personalizeKey = `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`

var (
	backdropOnce sync.Once
	backdropKnd  backdropKind
)

// harnessBackdrop is this launch's main-window backdrop, decided once.
func harnessBackdrop() backdropKind {
	backdropOnce.Do(func() {
		build := 0
		if info, err := w32.GetWindowsVersionInfo(); err == nil && info != nil {
			build = info.Build
		}
		kind, why := chooseBackdrop(os.Getenv(backdropEnv), build)
		backdropKnd = kind
		name := string(kind)
		if kind == backdropNone {
			name = "none (solid window)"
		}
		log.Printf("window: backdrop %s (%s); transparency effects on: %v", name, why, transparencyEnabled())
	})
	return backdropKnd
}

// harnessBackdropJS is the init script part for the main window (backdrop.go).
func harnessBackdropJS() string {
	kind := harnessBackdrop()
	if kind == backdropNone {
		return ""
	}
	// Every document starts solid; watchBackdrop turns the effect on when
	// its navigation completes (backdrop.go).
	return backdropInitJS(kind, false, os.Getenv(backdropTintEnv))
}

// applyBackdropOptions makes the main window translucent with the chosen
// system backdrop: Wails then creates it with WS_EX_NOREDIRECTIONBITMAP, a
// transparent WebView2 background (SetBackgroundColour keeps it transparent on
// theme changes) and DWMWA_SYSTEMBACKDROP_TYPE. Without a backdrop the
// options stay solid, exactly as before.
func applyBackdropOptions(opts *application.WebviewWindowOptions) {
	switch harnessBackdrop() {
	case backdropAcrylic:
		opts.BackgroundType = application.BackgroundTypeTranslucent
		opts.Windows.BackdropType = application.Acrylic
	case backdropMica:
		opts.BackgroundType = application.BackgroundTypeTranslucent
		opts.Windows.BackdropType = application.Mica
	}
}

// transparencyEnabled reads Settings > Personalisation > Colours >
// Transparency effects; missing means on (the Windows default).
func transparencyEnabled() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, personalizeKey, registry.QUERY_VALUE)
	if err != nil {
		return true
	}
	defer k.Close()
	return readTransparency(k)
}

func readTransparency(k registry.Key) bool {
	v, _, err := k.GetIntegerValue("EnableTransparency")
	if err != nil {
		return true
	}
	return v != 0
}

var procGetSystemPowerStatus = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetSystemPowerStatus")

// systemPowerStatus is SYSTEM_POWER_STATUS.
type systemPowerStatus struct {
	ACLineStatus        uint8
	BatteryFlag         uint8
	BatteryLifePercent  uint8
	SystemStatusFlag    uint8
	BatteryLifeTime     uint32
	BatteryFullLifeTime uint32
}

// onBatteryPower: running on battery, or battery saver is on
// (batteryPower). A failed call counts as mains power.
func onBatteryPower() bool {
	var st systemPowerStatus
	if r, _, _ := procGetSystemPowerStatus.Call(uintptr(unsafe.Pointer(&st))); r == 0 {
		return false
	}
	return batteryPower(st.ACLineStatus, st.SystemStatusFlag)
}

// backdropSolidDelay: how long after telling the page to go solid the shell
// turns the system backdrop off; past the page's fade (backdropPageFadeMs)
// plus the time the script takes to reach it.
const backdropSolidDelay = 700 * time.Millisecond

// setSystemBackdrop switches DWMWA_SYSTEMBACKDROP_TYPE between the chosen
// backdrop and none, on the UI thread. Turned off on an inactive window, the
// non-client area (held active while the backdrop showed) is let go to its
// inactive look, so the Windows 11 accent border does not stay lit.
func setSystemBackdrop(win *application.WebviewWindow, kind backdropKind, on bool) {
	value := application.None
	if on {
		switch kind {
		case backdropAcrylic:
			value = application.Acrylic
		case backdropMica:
			value = application.Mica
		}
	}
	application.InvokeAsync(func() {
		h := uintptr(win.NativeWindow())
		if h == 0 {
			return
		}
		w32.EnableTranslucency(h, uint32(value))
		if !on && uintptr(w32.GetForegroundWindow()) != h {
			w32.DefWindowProc(w32.HWND(h), w32.WM_NCACTIVATE, 0, 0)
		}
	})
}

var (
	transparencyWatchOnce sync.Once
	transparencyMu        sync.Mutex
	transparencyListener  func(bool)
)

// onTransparencyChange calls fn (replacing an earlier one) whenever the
// Transparency effects switch flips. One goroutine blocks in
// RegNotifyChangeKeyValue on the Personalize key for the whole run; no
// polling.
func onTransparencyChange(fn func(bool)) {
	transparencyMu.Lock()
	transparencyListener = fn
	transparencyMu.Unlock()
	transparencyWatchOnce.Do(func() {
		go func() {
			k, err := registry.OpenKey(registry.CURRENT_USER, personalizeKey, registry.QUERY_VALUE|registry.NOTIFY)
			if err != nil {
				log.Printf("window: backdrop: cannot watch the transparency setting: %v", err)
				return
			}
			defer k.Close()
			last := readTransparency(k)
			for {
				if err := windows.RegNotifyChangeKeyValue(windows.Handle(k), false, windows.REG_NOTIFY_CHANGE_LAST_SET, 0, false); err != nil {
					log.Printf("window: backdrop: transparency watch stopped: %v", err)
					return
				}
				now := readTransparency(k)
				if now == last {
					continue
				}
				last = now
				log.Printf("window: backdrop: transparency effects on: %v", now)
				transparencyMu.Lock()
				fn := transparencyListener
				transparencyMu.Unlock()
				if fn != nil {
					fn(now)
				}
			}
		}()
	})
}

// What turns the backdrop off when the window is deactivated: DWM draws a
// DWMWA_SYSTEMBACKDROP_TYPE backdrop in its active form while the window's
// non-client area is active, and that state is what DefWindowProc records for
// WM_NCACTIVATE (Windows sends WM_NCACTIVATE(FALSE) just before
// WM_ACTIVATE(WA_INACTIVE)). No documented attribute keeps it on
// (DWMWA_USE_HOSTBACKDROPBRUSH is for in-app composition brushes), so in keep
// mode the hook below answers a deactivating WM_NCACTIVATE with
// DefWindowProc(wParam=TRUE) and returns TRUE: the non-client area, and with
// it the acrylic, stays in its active state, while the deactivation itself
// goes ahead — WM_ACTIVATE (Wails' WindowInactive, which tells the page),
// focus, the taskbar button and Alt-Tab are untouched. The caption buttons are
// page-drawn, so no native caption shows the "wrong" state.
var (
	backdropHWND atomic.Uintptr
	backdropKeep atomic.Bool
)

func init() {
	backdropWndProc = keepBackdropWndProc
}

func keepBackdropWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool) {
	if msg != w32.WM_NCACTIVATE || wParam != 0 || hwnd == 0 || !backdropKeep.Load() || hwnd != backdropHWND.Load() {
		return 0, false
	}
	w32.DefWindowProc(w32.HWND(hwnd), w32.WM_NCACTIVATE, 1, lParam)
	return 1, true
}

// watchBackdrop keeps the window and the page in step with
// backdropPageState: the system backdrop on or off (DWMWA_SYSTEMBACKDROP_TYPE)
// and the page's attributes, ordered so that nothing flashes (backdrop.go).
// Every event just asks for a step; the step reads the real state
// (backdropSequencer).
//
// Every new document starts solid (harnessBackdropJS) and gets the current
// state when its navigation completes. Active is whether the window is the
// foreground one right now, so a hidden window is solid until reveal shows
// and focuses it.
func watchBackdrop(win *application.WebviewWindow) {
	kind := harnessBackdrop()
	if kind == backdropNone {
		return
	}
	keep := keepBackdropInactive(os.Getenv(backdropInactiveEnv))
	mode := "solid"
	if keep {
		mode = "keep"
	}
	remember := func() {
		if h := uintptr(win.NativeWindow()); h != 0 {
			backdropHWND.Store(h)
		}
	}
	remember()
	lastBattery := onBatteryPower()
	log.Printf("window: backdrop while inactive: %s; setting on: %v; on battery: %v", mode, backdropSettingEnabled(), lastBattery)
	q := &backdropSequencer{
		systemOn: true, // Wails made the window with the backdrop on
		// Under q.mu.
		read: func() backdropInputs {
			h := backdropHWND.Load()
			battery := onBatteryPower()
			if battery != lastBattery {
				lastBattery = battery
				log.Printf("window: backdrop: on battery: %v", battery)
			}
			return backdropInputs{
				enabled:      backdropSettingEnabled(),
				transparency: transparencyEnabled(),
				battery:      battery,
				active:       h != 0 && uintptr(w32.GetForegroundWindow()) == h,
				keepInactive: keep,
			}
		},
		setSystem:  func(on bool) { setSystemBackdrop(win, kind, on) },
		sendPage:   func(p backdropPage) { win.ExecJS(backdropStateJS(p.on, p.inactive)) },
		keepActive: backdropKeep.Store,
		after:      func(d time.Duration, f func()) { time.AfterFunc(d, f) },
		solidDelay: backdropSolidDelay,
	}
	backdropKeep.Store(transparencyEnabled())
	// A mouse click back into the window arrives as WindowClickActive
	// (WA_CLICKACTIVE), not WindowActive. Battery saver can be flipped from
	// the quick settings flyout, which takes the focus: the step on the way
	// back reads it again.
	activation := func(*application.WindowEvent) {
		remember()
		q.step(false)
	}
	win.OnWindowEvent(events.Windows.WindowActive, activation)
	win.OnWindowEvent(events.Windows.WindowClickActive, activation)
	win.OnWindowEvent(events.Windows.WindowInactive, activation)
	win.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(*application.WindowEvent) {
		remember()
		q.step(true)
	})
	onTransparencyChange(func(bool) { q.step(false) })
	onBackdropSetting(func(bool) { q.step(false) })
	// WM_POWERBROADCAST PBT_APMPOWERSTATUSCHANGE (plugged in or out, battery
	// saver), which Wails turns into this application event.
	if app := application.Get(); app != nil {
		power := func(*application.ApplicationEvent) { q.step(false) }
		app.Event.OnApplicationEvent(events.Windows.APMPowerStatusChange, power)
		app.Event.OnApplicationEvent(events.Windows.APMPowerSettingChange, power)
	}
}
