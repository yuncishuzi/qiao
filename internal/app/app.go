package app

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// assetHandler serves the prep page at / and other embedded files (icon, versions)
// at their repo paths. Wails looks for index.html at the FS root, so frontend/
// is mounted there instead of exposing /frontend/index.html.
func assetHandler(assets embed.FS) http.Handler {
	frontend, err := fs.Sub(assets, "frontend")
	if err != nil {
		return application.AssetFileServerFS(assets)
	}
	page := application.AssetFileServerFS(frontend)
	files := http.FileServer(http.FS(assets))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/build/") {
			files.ServeHTTP(w, r)
			return
		}
		page.ServeHTTP(w, r)
	})
}

// Run starts the desktop shell.
func Run(assets embed.FS) {
	// The cleanup process an uninstall leaves behind: nothing else of the
	// app may run in it (no layout, log, single-instance, window).
	if planPath, ok := finishUninstallPlanPath(os.Args); ok {
		finishUninstall(planPath)
		return
	}
	// The crash watch of a running client (crashwatch.go): nothing else of
	// the app runs in it.
	if pid, dir, exitOnly, ok := crashWatchArgs(os.Args); ok {
		runCrashWatchProcess(pid, dir, exitOnly)
		return
	}
	// Started at login (autostart.go): no window until the user asks. Read
	// before prepareLayout, whose restart passes it on.
	background := takeBackgroundLaunch()
	// Windows: where Qiao's folders are, and the one-time move out of
	// %APPDATA%\Qiao, before anything (qiao.log included) opens a file there.
	relaunched := prepareLayout()
	startLogFile()
	flushEarlyLog()
	if relaunched {
		return
	}
	// What earlier uninstalls left in %TEMP% (install.go).
	go cleanOldUninstallCopies(os.TempDir(), time.Now())
	// Settings → Apps → Qiao → 卸载 (Windows): the uninstall window, or no
	// window with --quiet (uninstall_window.go). Never Wails' single-instance
	// hand-off to a running client: that would just open its main window.
	if o, ok := parseUninstallArgs(os.Args); ok && uninstallSupported {
		runUninstall(assets, o)
		return
	}
	waitForOldClient()
	readUpdateResult()
	dropDeadLocalProxies()
	if handleAppLifecycle() {
		return
	}
	// Every window from here on (the installer's too) is a WebView2 one, and
	// without the Runtime Wails exits without a word (webview2.go).
	webView2OK, webView2Prompted := ensureWebView2()
	if !webView2OK {
		return
	}
	// The user just installed it from the boxes and expects Qiao's window,
	// even when this was a start at login.
	if webView2Prompted && background {
		background = false
		endBackgroundLaunchEarly()
	}
	if firstInstallPending() {
		runFirstInstall(assets)
		return
	}
	if background {
		log.Printf("background launch: tray only until the user opens Qiao")
	}
	// macOS cannot pass backgroundArg to a login item: a start while the
	// login item is on stays hidden until the launch event says how it came
	// about (holdForLaunchVerdict).
	maybeLoginLaunch := !background && loginLaunchPossible()
	go syncAutostart(false)
	launchUpdate, launchInstall := stagedUpdateAtLaunch()
	initUserPATH()
	loadStartupLocale()
	purgeStartupCookies()

	ui := &shellWindows{}
	// Before anything below can ask for a window (an update installed at
	// launch announces itself through showPrep).
	if background || maybeLoginLaunch {
		ui.startInBackground()
	}
	notes := newNotifier()
	var app *application.App
	app = application.New(application.Options{
		Name:        appDisplayName(),
		Description: "Qiao desktop client",
		Assets: application.AssetOptions{
			Handler: assetHandler(assets),
		},
		Windows: application.WindowsOptions{
			WebviewUserDataPath: webviewUserDataPath(),
			WndProcInterceptor:  hostWndProc,
			// Chromium on Windows stretches the whole page when a touchpad
			// scroll runs past a list's edge (elastic overscroll). Fine in a
			// browser, wrong in an app window: the sidebar, caption and input
			// slide along with it. The Bot browser tab has its own
			// environment (winBrowserArgs) and keeps Edge's behaviour.
			DisabledFeatures: []string{"ElasticOverscroll"},
			// Dev builds: WebView2's CDP for the debug menu's screenshots
			// (devhost_dev.go); nil in release builds.
			AdditionalBrowserArgs: devBrowserArgs(),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: appBundleID(),
			// Same as the tray: restores a minimised window and brings one
			// left off screen back.
			// A background launch has no window yet: reveal makes the
			// current one (the main window once dsh is up).
			OnSecondInstanceLaunch: func(d application.SecondInstanceData) {
				if !secondLaunchOpensWindow(d.Args) {
					log.Printf("second launch %q: not opening the window", d.Args)
					return
				}
				ui.reveal()
			},
		},
		Services: []application.Service{application.NewService(notes)},
		// Wails reports its own errors, fatal ones too (a window or WebView2
		// that cannot be made, a panic in its callbacks, then os.Exit), through
		// its logger, which a release build does not keep: into qiao.log with
		// them, or the app just vanishes.
		ErrorHandler: func(err error) { log.Printf("wails: %v", err) },
		RawMessageHandler: func(win application.Window, message string, origin *application.OriginInfo) {
			// Only the window's own page, never a frame in it (frame_gate.go).
			if !fromMainFrame(origin, runtime.GOOS) {
				logFrameDrop(message, origin)
				return
			}
			if hostLane.handle(win, origin, message) {
				return
			}
			if handleWindowCaptionMessage(win, message) {
				return
			}
			if handleBrowserMessage(win, message) {
				return
			}
			// 设置 → 通用 「界面大小」 (uizoom.go).
			if handleUIZoomMessage(win, message) {
				return
			}
			// 设置 → 外观 「主题色」 (palette.go).
			if handlePaletteMessage(message) {
				return
			}
			// 设置 → 外观 「透明效果」 (backdrop.go).
			if handleBackdropMessage(message) {
				return
			}
			// 设置 → 外观 「应用图标」 (appicon.go).
			if handleAppIconMessage(message) {
				return
			}
			handleRawWebviewMessage(app, message)
		},
	})
	ui.app = app
	// Past the single-instance check: this is the client that runs.
	crashQuitExpected := startCrashWatchForSelf()
	wireNotifications(app, ui, notes)
	wireAttention(app, ui)
	// 快捷输入: the global shortcut's box (quick.go; dev builds on macOS).
	wireQuickBox(app)
	disableNativeContextMenus()
	installHostPaths()
	registerThemeEvents(app)
	// 设置 → 外观 「应用图标」: the chosen icon before the first window shows.
	startAppIcon()

	ctx, cancel := context.WithCancel(context.Background())
	offer := newUpdateCapsule()
	if err := writeLaunchPatch(); err != nil {
		log.Printf("launch patch: %v", err)
	}

	var (
		dsh  *DSH
		prep prepState
	)

	emitPrep := func(p PrepProgress) {
		prep.store(p)
		app.Event.Emit(prepEvent, p)
	}

	// Notes load in the background: when they arrive for the client version the
	// offer is showing, emit the offer again so the UI can render them.
	notesLoadedHook = func(v string) {
		if kind, ver, ok := offer.pending(); ok && kind == capsuleKindApp && ver == v {
			emitPrep(offer.progress())
		}
	}

	// An offer a background launch put off (waitStartupOfferIn), shown when
	// the user opens Qiao (ui.onLeaveBackground below).
	var offerDeferred atomic.Bool
	presentOffer := func() {
		if _, _, ok := offer.pending(); !ok {
			return
		}
		ui.showPrep()
		emitPrep(offer.progress())
	}

	dsh = NewDSH(DSHConfig{
		OnPrep: func(p PrepProgress) {
			prep.store(p)
			switch p.Stage {
			case "download", "unpack", "error", "update", prepRecoverStage:
				app.Event.Emit(showPrepEvent)
			}
			app.Event.Emit(prepEvent, p)
		},
		AfterResolve: func(ctx context.Context, d *DSH) {
			waitStartupOfferIn(ctx, d, offer, presentOffer, emitPrep, &offerInBackground{
				hidden:   backgroundNow.Load,
				left:     backgroundLeft,
				waits:    pinRetryWaits(),
				deferred: func() { offerDeferred.Store(true) },
			})
		},
	}, func(dshURL string) {
		hostLane.setURL(dshURL)
		if _, _, ok := offer.pending(); ok {
			return
		}
		// The recover card stays what prep.last() says: its 停用并重启 / 以后再说
		// go to restartAfterRecover only while it does.
		if p, ok := prep.last(); !ok || p.Stage != prepRecoverStage {
			emitPrep(prepReadyProgress())
		}
		app.Event.Emit(openHarnessEvent, dshURL)
	})

	app.Event.On(openHarnessEvent, func(e *application.CustomEvent) {
		dshURL, _ := e.Data.(string)
		if dshURL == "" {
			return
		}
		ui.showHarness(dshURL)
	})

	app.Event.On(showPrepEvent, func(*application.CustomEvent) {
		ui.showPrep()
	})

	app.Event.On(prepReadyEvent, func(*application.CustomEvent) {
		app.Event.Emit(themePrefEvent, prepThemePreference())
		app.Event.Emit(localePrefEvent, loadStartupLocale())
		if _, _, ok := offer.pending(); ok {
			app.Event.Emit(prepEvent, offer.progress())
			return
		}
		if p, ok := prep.last(); ok {
			app.Event.Emit(prepEvent, p)
		}
	})

	var supervising atomic.Bool
	runSupervisor := func() {
		if !supervising.CompareAndSwap(false, true) {
			return
		}
		defer supervising.Store(false)
		if err := dsh.Start(ctx); err != nil {
			log.Printf("dsh supervisor stopped: %v", err)
		}
	}

	presentRecover := func(blamed string) {
		if _, _, ok := offer.pending(); ok {
			return
		}
		ui.showPrep()
		emitPrep(recoverPrepProgress(dsh.home(), blamed))
	}

	restartAfterRecover := func(names []string) {
		if len(names) > 0 {
			if err := disableProfileBundles(dsh.home(), names); err != nil {
				log.Printf("disable plugins: %v", err)
				p := recoverPrepProgress(dsh.home(), "")
				p.Message = err.Error()
				ui.showPrep()
				emitPrep(p)
				return
			}
		}
		emitPrep(prepStartProgress())
		if supervising.Load() {
			log.Printf("dsh recover: restarting (disable=%v)", names)
			dsh.killCurrent()
			return
		}
		log.Printf("dsh recover: starting supervisor (disable=%v)", names)
		go runSupervisor()
	}

	// Settings → Backup & restore staged a backup: restart dsh so launchOnce
	// swaps it in before dsh opens the home again.
	app.Event.On(restoreEvent, func(*application.CustomEvent) {
		if !hasStagedRestore(dsh.home()) {
			return
		}
		ui.showPrep()
		emitPrep(PrepProgress{Stage: "start", Message: stagedRestoreMessage(dsh.home())})
		if supervising.Load() {
			log.Printf("restore: restarting dsh")
			dsh.killCurrent()
			return
		}
		go runSupervisor()
	})

	app.Event.On(harnessReadyEvent, func(*application.CustomEvent) {
		ui.harnessReady()
	})
	app.Event.On(bootFailEvent, func(e *application.CustomEvent) {
		text, _ := e.Data.(string)
		log.Printf("dsh boot failed: %s", redactLogLine(text))
		presentRecover(text)
	})

	// "Check for updates" from a menu (macOS app menu, tray); the About page
	// posts its own request id instead (external.go). Both end up on
	// checkUpdateEvent, handled with the update loop below.
	checkUpdateFromMenu := func() { app.Event.Emit(checkUpdateEvent, updateCheckMenuID) }
	app.Menu.Set(appMenu(app, checkUpdateFromMenu))
	// Restarting to update from the tray is the user opening Qiao: the welcome
	// window it brings up must not stay hidden.
	updateItem := setupTray(app, ui.reveal, func() {
		ui.leaveBackground()
		app.Event.Emit(applyUpdateEvent, true)
	}, checkUpdateFromMenu)
	// Clicking the Dock icon after the window was closed to the tray. A hook,
	// not a listener: Wails' own reopen listener shows every hidden window,
	// prep and harness alike, on its own goroutine, so it could race reveal
	// and leave both on screen. Cancelling here keeps listeners from running.
	app.Event.RegisterApplicationEventHook(events.Mac.ApplicationShouldHandleReopen, func(e *application.ApplicationEvent) {
		e.Cancel()
		ui.reveal()
	})

	app.Event.On(copyDiagnosticsEvent, func(*application.CustomEvent) {
		p, _ := prep.last()
		app.Clipboard.SetText(currentDiagnostics(p))
		log.Printf("diagnostics copied (stage %s)", p.Stage)
	})

	app.Event.On(prepRetryEvent, func(*application.CustomEvent) {
		if _, _, ok := offer.pending(); ok {
			go applyAllUpdates(ctx, app, emitPrep, presentOffer, dsh, offer)
			return
		}
		if p, ok := prep.last(); ok && p.Stage == prepRecoverStage {
			restartAfterRecover(nil)
			return
		}
		if url := dsh.LastURL(); url != "" && supervising.Load() {
			app.Event.Emit(openHarnessEvent, url)
			return
		}
		go runSupervisor()
	})

	// Whether a session runs (autostart_update.go), before a restart Qiao
	// makes on its own.
	busyNow := func(c context.Context) (bool, error) { return dshBusy(c, dsh.LastURL(), supervising.Load()) }

	// An Office component that landed after dsh started (a background
	// install, a retry) is enabled by restarting dsh once it is idle, or at
	// once when the user clicks 立即启用 (office_enable.go).
	go officeEnable.run(ctx, officeEnableDeps{
		installed: func() bool { return officeReady(dsh.Source()) == nil },
		loaded:    dsh.OfficeLoaded,
		running:   func() bool { return supervising.Load() && dsh.Up() },
		busy:      busyNow,
		restart:   dsh.killCurrent,
	})

	// A client downloaded in the background installs when the user picks
	// "restart to update" (sidebar account button or tray), else at the next
	// launch, in the background (stagedUpdateAtLaunch). The two share one gate:
	// clicking restart while the launch install runs must not install twice.
	app.Event.On(applyUpdateEvent, func(e *application.CustomEvent) {
		// From the first open after a macOS background launch, not a click:
		// checked once more right before the restart.
		fromReveal := e.Data == applyOnRevealData
		if !installingUpdate.CompareAndSwap(false, true) {
			return
		}
		s, ok := readStagedUpdate()
		if !ok {
			installingUpdate.Store(false)
			return
		}
		ui.showPrep()
		emitPrep(PrepProgress{Stage: "update", Message: currentUI().InstallingClient})
		go func() {
			defer installingUpdate.Store(false)
			// The download may have waited for hours: ask the channel once more
			// here, so installing it does not leave a version released meanwhile
			// for a second prompt and a second restart. A failure keeps what was
			// downloaded rather than leaving the user with no update at all.
			recheck, cancel := context.WithTimeout(ctx, updateRecheckTimeout)
			if staged, err := stageShellUpdate(recheck); err == nil && staged.Version != "" {
				s = staged
			} else if err != nil {
				log.Printf("client update: keeping the downloaded %s (%v)", s.Version, err)
			}
			cancel()
			if fromReveal {
				c, stop := context.WithTimeout(ctx, 15*time.Second)
				busy, err := busyNow(c)
				stop()
				if !quietRestartOK(s.Attempted, true, busy, err) {
					log.Printf("background update: not now (tried before=%v, busy=%v, err=%v); left to the tray notice", s.Attempted, busy, err)
					emitPrep(prepStartProgress())
					if url := dsh.LastURL(); url != "" {
						app.Event.Emit(openHarnessEvent, url)
					}
					return
				}
			}
			restarts, err := installStagedUpdate(s)
			switch {
			case restarts:
				app.Quit()
			case err != nil:
				emitPrep(PrepProgress{Stage: "error", Message: fmt.Sprintf(currentUI().UpdateInstallFailed, err)})
			default:
				emitPrep(PrepProgress{Stage: "error", Message: currentUI().UpdateOpenedImage})
			}
		}()
	})
	// The notes file (staged update, just-installed update, recent versions)
	// is written once the notes arrive; see notes.go.
	if s, ok := readStagedUpdate(); ok {
		prefetchUpdateNotes(s.Version)
		updateItem.showAtLaunch(s.Version)
	} else {
		prefetchUpdateNotes(shellVersion())
	}
	// A client update while no window has been shown since a background
	// launch (autostart_update.go): Windows installs it once no session runs
	// and restarts into the tray; macOS installs it when the user first opens
	// Qiao. backgroundStaged reports false when it is the usual notice.
	var installOnReveal atomic.Bool
	installQuietly := func(s stagedUpdate) {
		if !waitForIdle(ctx, backgroundLeft, 30*time.Second, busyNow) || !backgroundNow.Load() {
			return
		}
		if !installingUpdate.CompareAndSwap(false, true) {
			return
		}
		defer installingUpdate.Store(false)
		// As installStagedInBackground: a release published meanwhile is the
		// one to install.
		recheck, cancel := context.WithTimeout(ctx, updateRecheckTimeout)
		if newer, err := stageShellUpdate(recheck); err == nil && newer.Version != "" {
			s = newer
		}
		cancel()
		// The recheck took a while: a turn may have started, the user may
		// have opened Qiao.
		c, stop := context.WithTimeout(ctx, 15*time.Second)
		busy, err := busyNow(c)
		stop()
		if !quietRestartOK(s.Attempted, backgroundNow.Load(), busy, err) {
			log.Printf("background update: %s not now (tried before=%v, busy=%v, err=%v); left to the tray notice", s.Version, s.Attempted, busy, err)
			return
		}
		log.Printf("background update: installing %s, staying in the tray", s.Version)
		restarts, err := installStagedUpdate(s)
		if err != nil {
			log.Printf("background update: %v; left for the user", err)
			return
		}
		if restarts {
			app.Quit()
		}
	}
	backgroundStaged := func(s stagedUpdate) bool {
		switch backgroundStagedAction(s, backgroundNow.Load(), runtime.GOOS) {
		case updateInstall:
			go installQuietly(s)
			return true
		case updateOnReveal:
			log.Printf("background update: %s installs when Qiao is opened", s.Version)
			installOnReveal.Store(true)
			return true
		}
		return false
	}
	ui.setOnLeaveBackground(func() {
		if offerDeferred.Swap(false) {
			offer.restoreAppIfPending()
			presentOffer()
		}
		if installOnReveal.Swap(false) {
			go func() {
				c, cancel := context.WithTimeout(ctx, 5*time.Second)
				busy, err := busyNow(c)
				cancel()
				if s, ok := readStagedUpdate(); !ok || !revealInstalls(!s.Attempted, busy, err) {
					log.Printf("background update: a session is running or cannot be checked (busy=%v, err=%v); left to the tray notice", busy, err)
					return
				}
				app.Event.Emit(applyUpdateEvent, applyOnRevealData)
			}()
		}
	})
	// Manual checks run inside the update loop; a dev build has no loop and
	// answers "unavailable" at once. A request while one is queued is dropped:
	// the page polls the status file and sees the check already under way.
	checkNow := make(chan string, 1)
	updateChecked := func(st updateCheckStatus) {
		if req, ok := updateCheckNotice(st); ok {
			app.Event.Emit(notifyEvent, req)
		}
	}
	app.Event.On(checkUpdateEvent, func(e *application.CustomEvent) {
		id, _ := e.Data.(string)
		if id == "" {
			return
		}
		if UpdateBaseURL == "" {
			_, st := manualUpdateCheck(ctx, id, func(s updateCheckStatus) {
				if err := writeUpdateCheck(s); err != nil {
					log.Printf("update check: %v", err)
				}
			})
			updateChecked(st)
			return
		}
		select {
		case checkNow <- id:
		default:
		}
	})
	if UpdateBaseURL != "" {
		go runUpdateLoop(ctx, checkNow, func(s stagedUpdate) {
			updateItem.show(s.Version)
			backgroundStaged(s)
		}, updateChecked)
	}
	// A client downloaded during an earlier run installs now — but after asking
	// the channel once more, and only once the window can say what it is doing:
	// waiting for the network before opening would hold the launch up.
	if launchInstall && !backgroundStaged(launchUpdate) {
		go func() {
			if !installingUpdate.CompareAndSwap(false, true) {
				return
			}
			defer installingUpdate.Store(false)
			installStagedInBackground(ctx, launchUpdate, func() {
				ui.showPrep()
				emitPrep(PrepProgress{Stage: "update", Message: currentUI().InstallingClient})
			}, app.Quit, func(err error) {
				// The error page's 重试 (prepRetryEvent) goes back to the harness.
				emitPrep(PrepProgress{Stage: "error", Message: fmt.Sprintf(currentUI().UpdateInstallFailed, err)})
			})
		}()
	}

	app.Event.On(prepApplyEvent, func(e *application.CustomEvent) {
		if p, ok := prep.last(); ok && p.Stage == prepRecoverStage {
			go restartAfterRecover(parseRecoverNames(e.Data))
			return
		}
		go applyAllUpdates(ctx, app, emitPrep, presentOffer, dsh, offer)
	})

	app.Event.On(prepLaterEvent, func(*application.CustomEvent) {
		if p, ok := prep.last(); ok && p.Stage == prepRecoverStage {
			go restartAfterRecover(nil)
			return
		}
		offer.proceed()
		if url := dsh.LastURL(); url != "" {
			app.Event.Emit(openHarnessEvent, url)
		}
	})

	prep.store(prepStartProgress())
	// The welcome window (welcome.go). Signed in: it waits welcomeQuietStart
	// and stays away if the main window is up by then; anything that needs it
	// sooner (sign-in, an offer, a download, an error) calls showPrep. A
	// background launch shows nothing: what showPrep asks for meanwhile
	// waits, hidden, for the user to open Qiao (shellWindows.reveal).
	show := launchWindowPlan(background, hasLocalHome(), prepDemoDuration() != 0)
	switch {
	case show == launchShowNothing:
		// Tray only (ui.startInBackground above).
	case maybeLoginLaunch:
		holdForLaunchVerdict(ui, show, func(start func()) {
			app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) { start() })
		})
	case show == launchShowQuiet:
		ui.showPrepQuietly(welcomeQuietStart)
	default:
		ui.showPrep()
	}
	// Missing components start downloading now, whether or not the user is
	// dsh is up; dsh.Start joins them (prefetch.go).
	go prefetchComponents(ctx)
	go func() {
		// QIAO_PREP_DEMO：先把「下载、安装组件」演一遍（看「正在安装 N%」用），不真的下载
		if d := prepDemoDuration(); d > 0 {
			runPrepDemo(ctx, emitPrep, d)
			emitPrep(prepStartProgress())
		}
		runSupervisor()
	}()

	app.OnShutdown(func() {
		crashQuitExpected()
		cancel()
		dsh.Close()
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

func waitStartupOffer(
	ctx context.Context,
	dsh *DSH,
	offer *updateCapsule,
	present func(),
	emit func(PrepProgress),
) {
	waitStartupOfferIn(ctx, dsh, offer, present, emit, nil)
}

// offerInBackground is how a background launch handles startup offers
// (autostart_update.go).
type offerInBackground struct {
	hidden func() bool     // still in the tray, no window shown yet
	left   <-chan struct{} // closes when the user opens Qiao
	waits  []time.Duration // retries of the pinned runtime
	// deferred: an offer was put off until the user opens Qiao.
	deferred func()
}

func waitStartupOfferIn(
	ctx context.Context,
	dsh *DSH,
	offer *updateCapsule,
	present func(),
	emit func(PrepProgress),
	bg *offerInBackground,
) {
	emit(prepStartProgress())
	simulateUpdates(offer)
	var failed error
	if !updateSimulationActive() {
		offerDSHUpdate(ctx, dsh, offer.showDSH)
		failed = switchToPinnedRuntime(ctx, emit, dsh, offer)
		// After boot the network may not be up yet: in the tray, try again
		// for a while rather than leave dsh waiting on an offer no one sees.
		if failed != nil && bg != nil && bg.hidden() && offer.dshVersion() != "" {
			failed = retryInBackground(ctx, bg.waits, bg.left, failed, func() error {
				return switchToPinnedRuntime(ctx, emit, dsh, offer)
			})
		}
	}
	_, _, pending := offer.pending()
	hidden := bg != nil && bg.hidden()
	switch backgroundOfferAction(hidden, offer.dshVersion() != "", pending) {
	case offerNone:
		return
	case offerDefer:
		log.Printf("background launch: update offer put off until Qiao is opened")
		offer.hide()
		bg.deferred()
		return
	}
	present()
	if failed != nil {
		p := offer.progress()
		p.Message = runtimeUpdateFailure(failed)
		emit(p)
	}
	offer.wait(ctx)
}

// switchToPinnedRuntime installs the runtime offerDSHUpdate found off the pin
// without asking: this client was only verified with its pinned runtime, so
// "later" would run it on one it was never tested with (a client update from
// 0.1.50 restarted on dsh 0.2.1 for 0.2.2). Only a failed download (offline,
// say) leaves the offer on the prep page, with the error, to retry or go on
// with the runtime at hand.
func switchToPinnedRuntime(ctx context.Context, emit func(PrepProgress), dsh *DSH, offer *updateCapsule) error {
	ver := offer.dshVersion()
	if ver == "" {
		return nil
	}
	if err := applyDSHUpdateNow(ctx, emit, dsh, ver); err != nil {
		log.Printf("dsh update: %v", err)
		return err
	}
	log.Printf("dsh update: switched to the pinned runtime %s", ver)
	offer.clearDSH()
	offer.restoreAppIfPending()
	return nil
}

// offerDSHUpdate offers switching to the pinned runtime when the one in use is
// any other version (older, or newer from before runtimes were pinned). It
// reads only local files, so it never waits on the network; at startup
// switchToPinnedRuntime then takes the offer up at once.
func offerDSHUpdate(_ context.Context, dsh *DSH, show func(string)) {
	src := dsh.Source()
	if !canUpdateDSH(src.Kind) {
		return
	}
	pin := pinnedDSHVersion()
	if !runtimeOffPin(installedDSHVersion(src), pin) {
		return
	}
	show(pin)
}

// applyingUpdates is held while applyAllUpdates runs: a second click on
// 更新 or 重试 (or a reload) while one runs is dropped, not a second install.
var applyingUpdates atomic.Bool

func applyAllUpdates(ctx context.Context, app *application.App, emit func(PrepProgress), present func(), dsh *DSH, offer *updateCapsule) {
	if !applyingUpdates.CompareAndSwap(false, true) {
		log.Printf("update: 已经在更新，这次点击跳过")
		return
	}
	defer applyingUpdates.Store(false)
	if offer.dshVersion() != "" {
		if err := applyDSHUpdateNow(ctx, emit, dsh, offer.dshVersion()); err != nil {
			log.Printf("dsh update: %v", err)
			offer.showDSH(offer.dshVersion())
			p := offer.progress()
			p.Message = runtimeUpdateFailure(err)
			emit(p)
			return
		}
		if dsh.LastURL() != "" {
			dsh.killCurrent()
		}
		offer.clearDSH()
	}
	if offer.appVersion() != "" {
		emit(PrepProgress{Stage: "update", Message: currentUI().SelectingSource})
		path, err := downloadDesktopUpdate(ctx, offer.appVersion(), emit)
		if err != nil {
			log.Printf("client update: %v", err)
			offer.restoreAppIfPending()
			emit(PrepProgress{Stage: "error", Message: runtimeInstallAdvice(err)})
			present()
			return
		}
		emit(PrepProgress{Stage: "update", Message: currentUI().InstallingClient})
		restarts, err := installDesktopPackage(path)
		if err != nil {
			log.Printf("client install: %v", err)
			offer.restoreAppIfPending()
			emit(PrepProgress{Stage: "error", Message: runtimeInstallAdvice(installLocalError{err})})
			present()
			return
		}
		if restarts {
			if app != nil {
				app.Quit()
			}
			return
		}
		offer.clearApp()
	}
	offer.proceed()
}

func applyDSHUpdateNow(ctx context.Context, emit func(PrepProgress), dsh *DSH, target string) error {
	if target == "" {
		target = pinnedDSHVersion()
	}
	emit(PrepProgress{
		Stage:   "update",
		Message: fmt.Sprintf(currentUI().UpdatingRuntime, target),
	})
	switch dsh.Source().Kind {
	case sourceCache, sourceBundled:
		err := fetchCachedRuntime(ctx, emit, target)
		if err == nil {
			noteInstallSizeChanged()
		}
		return err
	default:
		return errNoDSH
	}
}
