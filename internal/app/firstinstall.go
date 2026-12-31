package app

import (
	"context"
	"embed"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// The first install on a Windows computer with no Qiao (design §7, window:
// knowledge-base design/qiao-welcome-small, the welcome window's install
// states). A small fixed window, like a classic installer: 「安装」 with the folder and 「更改」;
// then it copies qiao.exe, writes the records, fetches the runtime and the
// components the client would otherwise fetch at its first start, starts
// the installed client and goes. Installed computers never see it.

const (
	// installerThemeEvent: the page's resolved theme ("dark"/"light").
	installerThemeEvent = "qiao:installer-theme"
	installerStateEvent = "qiao:installer"
	installerReadyEvent = "qiao:installer-ready"
	installPickEvent    = "qiao:install-pick"
	installConfirmEvent = "qiao:install-go"
	installRetryEvent   = "qiao:install-retry"
	installLaterEvent   = "qiao:install-later"
)

// firstInstallExitWait bounds the installer's Quit after starting the
// installed client (which waits up to oldClientQuitWait for it).
const firstInstallExitWait = 3 * time.Second

// installerCloseWait bounds how long closing the window waits for a
// component install to notice the cancel, so files are not left mid-rename.
const installerCloseWait = 5 * time.Second

// installReasonText is the line shown for a refused folder.
func installReasonText(ui uiText, reason string) string {
	if t := ui.InstallReasons[reason]; t != "" {
		return t
	}
	return ui.InstallReasons[installBadPath]
}

// installerComponents are what the window waits for before it starts the
// installed client: only what dsh needs to start, the runtime (whose install
// also builds the startup pack from the zip). Office and bsk are not waited
// for (2026-12-01: Office alone held the window 43 s on a slow line): the
// client's start fetches them in the background (prefetchComponents), records
// how Office went in office-status.json, and dsh starts without them. The
// window never begins an Office download, so there is no second one to race
// the client's; one a window of an older build left half done is resumed
// from its .part file.
var installerComponents = []func(ctx context.Context, report PrepReporter) error{
	func(ctx context.Context, report PrepReporter) error {
		ver := pinnedDSHVersion()
		if root := runtimeCacheDir(); runtimeLooksValid(root) && readRuntimeVersion(root) == ver {
			return nil
		}
		return fetchCachedRuntime(ctx, report, ver)
	},
}

func runInstallerComponents(ctx context.Context, step func(int), report PrepReporter) error {
	for i, c := range installerComponents {
		step(i)
		if err := c(ctx, report); err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	return nil
}

// installerPageURL has the prep page's query (lang, and kb/tour when not
// the defaults).
func installerPageURL() string {
	return "/install.html" + strings.TrimPrefix(prepPageURL(), "/")
}

// newInstallerWindow is the welcome window (welcome.go) on the install
// page: the same size and place as the one the installed client opens with
// next, so the hand-off reads as one window.
func newInstallerWindow(app *application.App) *application.WebviewWindow {
	dark := knownThemeDark()
	opts := welcomeWindowOptions(dark, installerPageURL())
	opts.Hidden = false
	win := app.Window.NewWithOptions(opts)
	markWelcomeWindow(win)
	deferBackgroundUntilReady(win)
	return win
}

// runFirstInstall is the installer process.
func runFirstInstall(assets embed.FS) {
	loadStartupLocale()
	model := newInstallerModel(installDir(), shellVersion())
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
		Name:        appDisplayName(),
		Description: "Qiao desktop client",
		Assets:      application.AssetOptions{Handler: assetHandler(assets)},
		Windows: application.WindowsOptions{
			WebviewUserDataPath: webviewUserDataPath(),
			DisabledFeatures:    []string{"ElasticOverscroll"},
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: appBundleID(),
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				if win := current(); win != nil {
					win.UnMinimise()
					win.Show()
					win.Focus()
				}
			},
		},
		ErrorHandler: func(err error) { log.Printf("wails: %v", err) },
		RawMessageHandler: func(w application.Window, message string, _ *application.OriginInfo) {
			handleWindowCaptionMessage(w, message)
		},
	})
	registerThemeEvents(app)
	emit := func() { app.Event.Emit(installerStateEvent, model.view()) }

	ctx, cancel := context.WithCancel(context.Background())
	var onClosing func(*application.WindowEvent)
	var (
		work    sync.WaitGroup
		running atomic.Bool
		leaving atomic.Bool
	)
	quit := func() {
		if !leaving.CompareAndSwap(false, true) {
			return
		}
		time.AfterFunc(firstInstallExitWait, func() {
			log.Printf("first install: quit is taking long; exiting")
			os.Exit(0)
		})
		app.Quit()
	}
	// startClient ends the installer: the client starts with everything
	// present (or fetches what is missing itself, after 「稍后」).
	startClient := func() {
		if !model.finish() {
			return
		}
		emit()
		if err := launchInstalledClient(); err != nil {
			log.Printf("first install: start the client: %v", err)
		}
		quit()
	}
	components := func() {
		if !running.CompareAndSwap(false, true) {
			return
		}
		work.Add(1)
		go func() {
			defer work.Done()
			defer running.Store(false)
			if !model.componentsStarted() {
				return
			}
			emit()
			report := throttlePrep(func(p PrepProgress) {
				model.progress(p)
				emit()
			}, 100*time.Millisecond)
			err := runInstallerComponents(ctx, func(i int) {
				model.componentStep(i)
				emit()
			}, report)
			if ctx.Err() != nil {
				// Closed: the client fetches what is missing at its start.
				log.Printf("first install: closed while fetching components")
				return
			}
			if err != nil {
				log.Printf("first install: components: %s", logErr(err))
				model.failed(runtimeInstallAdvice(err))
				emit()
				return
			}
			// The size for the apps list is the client's to work out, in
			// the background after it starts (ensureInstallMetadata): walking
			// the runtime's files here, under Defender, would hold the start.
			startClient()
		}()
	}

	// The page says which theme it shows: the native background follows, so
	// an area the WebView has not painted yet is never black. Through the
	// readiness gate (window_background.go).
	app.Event.On(installerThemeEvent, func(e *application.CustomEvent) {
		dark, _ := e.Data.(bool)
		if s, ok := e.Data.(string); ok {
			dark = s == "dark"
		}
		if w := current(); w != nil {
			setWindowBackground(w, welcomeBackground(dark))
		}
	})
	app.Event.On(installerReadyEvent, func(*application.CustomEvent) {
		app.Event.Emit(themePrefEvent, prepThemePreference())
		emit()
	})
	var picking atomic.Bool
	app.Event.On(installPickEvent, func(*application.CustomEvent) {
		if model.view().Phase != installerChoose || !picking.CompareAndSwap(false, true) {
			return
		}
		go func() {
			defer picking.Store(false)
			d := app.Dialog.OpenFile().CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(true).
				SetDirectory(nearestExisting(model.view().Dir))
			if win := current(); win != nil {
				d.AttachToWindow(win)
			}
			picked, err := d.PromptForSingleSelection()
			if err != nil || picked == "" {
				return
			}
			dir, reason := resolveInstallTarget(firstInstallEnv(), picked)
			if reason != "" {
				log.Printf("first install: %s refused (%s)", picked, reason)
				model.picked(picked, installReasonText(currentUI(), reason))
			} else {
				model.picked(dir, "")
			}
			emit()
		}()
	})
	app.Event.On(installConfirmEvent, func(*application.CustomEvent) {
		dir, ok := model.begin()
		if !ok {
			return
		}
		emit()
		work.Add(1)
		go func() {
			defer work.Done()
			// The default folder was never checked against the rules; a
			// picked one is checked again as it is (not re-resolved).
			checked, reason := checkInstallDir(firstInstallEnv(), dir)
			if reason != "" {
				model.installRefused(installReasonText(currentUI(), reason))
				emit()
				return
			}
			if err := performFirstInstall(checked); err != nil {
				log.Printf("first install into %s: %v", checked, err)
				model.installRefused(fmt.Sprintf(currentUI().InstallFailed, err))
				emit()
				return
			}
			log.Printf("first install: installed into %s", checked)
			if ctx.Err() != nil {
				return
			}
			components()
		}()
	})
	app.Event.On(installRetryEvent, func(*application.CustomEvent) {
		if model.view().Phase == installerFailed {
			components()
		}
	})
	app.Event.On(installLaterEvent, func(*application.CustomEvent) {
		if model.view().Phase == installerFailed {
			startClient()
		}
	})

	// Closing: stop a component download and let it put its files down (a
	// half download is resumed, a half unpack cleared, by the client's own
	// start), then quit. What is installed so far stays.
	onClosing = func(e *application.WindowEvent) {
		e.Cancel()
		cancel()
		go func() {
			done := make(chan struct{})
			go func() { work.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(installerCloseWait):
				log.Printf("first install: closing without waiting for the component install")
			}
			quit()
		}()
	}
	winMu.Lock()
	small = newInstallerWindow(app)
	winMu.Unlock()
	small.RegisterHook(events.Common.WindowClosing, onClosing)
	small.Show()
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
