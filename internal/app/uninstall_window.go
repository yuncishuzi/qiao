package app

import (
	"embed"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// The uninstall window (Windows; knowledge base design/qiao-welcome-small,
// shots uninstall-*): Settings → Apps → Qiao → 卸载 runs qiao.exe
// --uninstall, which opens the welcome window on frontend/uninstall.html:
// 「卸载 Qiao」, one checkbox for the data (off: only the program goes, see
// planUninstall), 「卸载」 and 「取消」; then 正在卸载…, 已卸载 and the window
// closes. --uninstall --quiet [--purge] does the same with no window.

const (
	uninstallerStateEvent = "qiao:uninstaller"
	uninstallerReadyEvent = "qiao:uninstall-ready"
	uninstallGoEvent      = "qiao:uninstall-go"
	uninstallCancelEvent  = "qiao:uninstall-cancel"

	// uninstallDoneClose is how long 「已卸载」 stays before the window goes.
	uninstallDoneClose = 1500 * time.Millisecond
	// uninstallWebviewPrefix names the window's WebView2 folder in %TEMP%:
	// not Qiao's own webview folder, which the full removal deletes and a
	// running client may hold.
	uninstallWebviewPrefix = "qiao-uninstall-webview-"
)

// uninstallerID is the uninstall window's own single-instance lock: a
// second --uninstall brings this window forward, and none of it ever
// reaches a running client (whose lock is appBundleID(), app.qiao.community).
var uninstallerID = appBundleID() + ".uninstall"

// uninstallSupported: only the Windows client has --uninstall; elsewhere
// the flag is ignored and the client starts as usual.
var uninstallSupported = runtime.GOOS == "windows"

// Uninstall window phases.
const (
	uninstallerConfirm = "confirm" // checkbox + 「卸载」 / 「取消」
	uninstallerRunning = "running" // 正在卸载…
	uninstallerDone    = "done"    // 已卸载, closing
	uninstallerFailed  = "failed"  // the error above the buttons again
)

// uninstallerView is what the page shows.
type uninstallerView struct {
	Phase   string `json:"phase"`
	Version string `json:"version"`
	// Purge is the checkbox's state at the start (--purge) and as last sent.
	Purge bool `json:"purge"`
	// Error is why the last try failed (phase failed).
	Error string `json:"error,omitempty"`
}

type uninstallerModel struct {
	mu sync.Mutex
	v  uninstallerView
}

func newUninstallerModel(version string, purge bool) *uninstallerModel {
	return &uninstallerModel{v: uninstallerView{Phase: uninstallerConfirm, Version: version, Purge: purge}}
}

func (m *uninstallerModel) view() uninstallerView {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.v
}

// begin starts the removal once: only from confirm or failed (a retry).
func (m *uninstallerModel) begin(purge bool) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.v.Phase != uninstallerConfirm && m.v.Phase != uninstallerFailed {
		return false
	}
	m.v.Phase, m.v.Purge, m.v.Error = uninstallerRunning, purge, ""
	return true
}

func (m *uninstallerModel) finished(errText string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if errText != "" {
		m.v.Phase, m.v.Error = uninstallerFailed, errText
		return
	}
	m.v.Phase = uninstallerDone
}

// busy: the removal is running; the window cannot be closed.
func (m *uninstallerModel) busy() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.v.Phase == uninstallerRunning
}

// uninstallErrorText is the window's one red line for a failed uninstall.
func uninstallErrorText(ui uiText, err error) string {
	if errors.Is(err, errUninstallRunning) {
		return ui.UninstallRunning
	}
	return fmt.Sprintf(ui.UninstallFailed, err)
}

// uninstallPurgeData reads the page's 「卸载」 event: the checkbox.
func uninstallPurgeData(data any) bool {
	switch v := data.(type) {
	case bool:
		return v
	case string:
		return v == "purge" || v == "true"
	case []any:
		if len(v) > 0 {
			return uninstallPurgeData(v[0])
		}
	case map[string]any:
		return uninstallPurgeData(v["purge"])
	}
	return false
}

// secondLaunchOpensWindow decides what a second start of qiao.exe handed to
// the running client (Wails single instance) does there: only a plain start
// opens the window. Never --uninstall (its own process and lock, see
// uninstallerID; a handed-over one must not open the main window either),
// the cleanup process, or a login start.
func secondLaunchOpensWindow(args []string) bool {
	if wantsUninstall(args) {
		return false
	}
	if _, ok := finishUninstallPlanPath(args); ok {
		return false
	}
	return !launchedInBackground(args, "")
}

func uninstallerPageURL() string {
	return "/uninstall.html" + strings.TrimPrefix(prepPageURL(), "/")
}

// runUninstall is the --uninstall process (Run).
func runUninstall(assets embed.FS, o uninstallOptions) {
	if o.Quiet {
		if err := uninstallProgram(o.Purge); err != nil {
			log.Printf("uninstall: %v", err)
			os.Exit(1)
		}
		return
	}
	loadStartupLocale()
	model := newUninstallerModel(shellVersion(), o.Purge)
	scratch := filepath.Join(os.TempDir(), fmt.Sprintf("%s%d", uninstallWebviewPrefix, os.Getpid()))
	uninstallScratch = []string{scratch}
	var (
		app   *application.App
		winMu sync.Mutex
		small *application.WebviewWindow
	)
	current := func() *application.WebviewWindow {
		winMu.Lock()
		defer winMu.Unlock()
		return small
	}
	app = application.New(application.Options{
		Name:        productDisplayName,
		Description: "Qiao desktop client",
		Assets:      application.AssetOptions{Handler: assetHandler(assets)},
		Windows: application.WindowsOptions{
			WebviewUserDataPath: scratch,
			DisabledFeatures:    []string{"ElasticOverscroll"},
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: uninstallerID,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				if win := current(); win != nil {
					win.UnMinimise()
					win.Show()
					win.Focus()
				}
			},
		},
		// A window that cannot start (WebView2 missing or broken) is a Wails
		// fatal error, and Wails exits right after this: ask with a native
		// box instead, or 卸载 in Settings would do nothing.
		ErrorHandler: func(err error) {
			log.Printf("wails: %v", err)
			if uninstallFallbackDue(err, model.view().Phase) {
				uninstallWithoutWindow()
			}
		},
		RawMessageHandler: func(w application.Window, message string, _ *application.OriginInfo) {
			handleWindowCaptionMessage(w, message)
		},
	})
	registerThemeEvents(app)
	emit := func() { app.Event.Emit(uninstallerStateEvent, model.view()) }

	var leaving atomic.Bool
	quit := func() {
		if !leaving.CompareAndSwap(false, true) {
			return
		}
		time.AfterFunc(firstInstallExitWait, func() { os.Exit(0) })
		app.Quit()
	}

	app.Event.On(installerThemeEvent, func(e *application.CustomEvent) {
		dark, _ := e.Data.(bool)
		if s, ok := e.Data.(string); ok {
			dark = s == "dark"
		}
		if w := current(); w != nil {
			setWindowBackground(w, welcomeBackground(dark))
		}
	})
	app.Event.On(uninstallerReadyEvent, func(*application.CustomEvent) {
		app.Event.Emit(themePrefEvent, prepThemePreference())
		emit()
	})
	app.Event.On(uninstallCancelEvent, func(*application.CustomEvent) {
		if !model.busy() {
			quit()
		}
	})
	app.Event.On(uninstallGoEvent, func(e *application.CustomEvent) {
		purge := uninstallPurgeData(e.Data)
		if !model.begin(purge) {
			return
		}
		emit()
		go func() {
			log.Printf("uninstall: confirmed (purge %v)", purge)
			err := uninstallProgram(purge)
			if err != nil {
				log.Printf("uninstall: %v", err)
				model.finished(uninstallErrorText(currentUI(), err))
				emit()
				return
			}
			model.finished("")
			emit()
			time.AfterFunc(uninstallDoneClose, quit)
		}()
	})

	winMu.Lock()
	dark := knownThemeDark()
	opts := welcomeWindowOptions(dark, uninstallerPageURL())
	opts.Hidden = false
	small = app.Window.NewWithOptions(opts)
	markWelcomeWindow(small)
	deferBackgroundUntilReady(small)
	winMu.Unlock()
	// Closing (— ✕, Alt+F4) is 「取消」; not while files are being removed.
	small.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		e.Cancel()
		if !model.busy() {
			quit()
		}
	})
	small.Show()
	if err := app.Run(); err != nil {
		log.Printf("uninstall window: %v", err)
		if model.view().Phase == uninstallerConfirm {
			uninstallWithoutWindow()
		}
		os.Exit(1)
	}
}

// uninstallFallbackDue: the uninstall window failed for good (a Wails fatal
// error) before the user chose anything.
func uninstallFallbackDue(err error, phase string) bool {
	var fatal *application.FatalError
	return errors.As(err, &fatal) && phase == uninstallerConfirm
}

var uninstallFallbackOnce sync.Once

// uninstallWithoutWindow is the uninstall window's stand-in: a native
// Yes/No box, then the data-keeping uninstall, then exit. Once only (Wails
// may report more than one fatal error on the way out).
func uninstallWithoutWindow() {
	uninstallFallbackOnce.Do(func() {
		ui := currentUI()
		if !confirmUninstallNative(ui.UninstallTitle, ui.UninstallFallbackBody) {
			log.Printf("uninstall: cancelled in the fallback box")
			os.Exit(0)
		}
		log.Printf("uninstall: confirmed in the fallback box (data kept)")
		if err := uninstallProgram(false); err != nil {
			log.Printf("uninstall: %v", err)
			showUninstallFailedNative(ui.UninstallTitle, uninstallErrorText(ui, err))
			os.Exit(1)
		}
		os.Exit(0)
	})
}
