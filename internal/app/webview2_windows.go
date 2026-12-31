//go:build windows

package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"qiao/internal/webview2/webviewloader"
)

// Native boxes only here: there is no WebView2 to draw a page with (see
// webview2.go). Task dialogs give the buttons their own words and a progress
// bar; a build without Qiao's manifest (no comctl32 v6) falls back to
// MessageBox Yes/No.

const (
	tdfAllowDialogCancellation = 0x0008
	tdfShowMarqueeProgressBar  = 0x0400
	tdfCallbackTimer           = 0x0800

	tdnCreated = 0
	tdnTimer   = 4

	wmUser                   = 0x0400
	tdmClickButton           = wmUser + 102
	tdmSetProgressBarMarquee = wmUser + 107

	tdWarningIcon     = 0xFFFF // MAKEINTRESOURCE(-1)
	appIconResourceID = 3      // the icon Wails' syso embeds

	// IDCANCEL: Esc and the close box give it too, so 退出/取消 use it.
	tdIDCancel   = 2
	tdIDInstall  = 100
	tdIDDownload = 101

	webView2PromptMutex = `Local\app.qiao.community.webview2`
)

var (
	// The same lookup as Wails' (pkg/w32): with Qiao's manifest it is
	// comctl32 v6, the one with TaskDialogIndirect.
	procTaskDialogIndirect = syscall.NewLazyDLL("comctl32.dll").NewProc("TaskDialogIndirect")

	wv2User32              = windows.NewLazySystemDLL("user32.dll")
	procWV2SetForeground   = wv2User32.NewProc("SetForegroundWindow")
	procWV2PostMessage     = wv2User32.NewProc("PostMessageW")
	procWV2SendMessage     = wv2User32.NewProc("SendMessageW")
	procWV2FindWindow      = wv2User32.NewProc("FindWindowW")
	procWV2LoadIcon        = wv2User32.NewProc("LoadIconW")
	procWV2ShowWindowAsync = wv2User32.NewProc("ShowWindowAsync")
)

// Dev builds: QIAO_TEST_NO_WEBVIEW2=1 takes the Runtime for missing until the
// setup has run; =always keeps it missing (the failure and waiting boxes).
var webView2TestSetupRan atomic.Bool

func webView2TestMissing() bool {
	if selfInstallEnabled { // release builds
		return false
	}
	switch os.Getenv("QIAO_TEST_NO_WEBVIEW2") {
	case "1":
		return !webView2TestSetupRan.Load()
	case "always":
		return true
	}
	return false
}

// usableWebView2Version is the installed Runtime's version, "" when there is none
// Wails could use: the same lookup Wails makes before each window.
func usableWebView2Version() string {
	if webView2TestMissing() {
		return ""
	}
	v, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString("")
	if err != nil {
		log.Printf("webview2: look up the runtime: %v", err)
		return ""
	}
	return v
}

// ensureWebView2 runs before the first window. With the Runtime there it
// only logs its version. Without it, it offers to install it and ok is true
// once it is there; false means quit (the user said no, or another Qiao is
// already asking). prompted: the user went through the boxes, so Qiao's
// window is what they expect next.
func ensureWebView2() (ok, prompted bool) {
	if v := usableWebView2Version(); v != "" {
		log.Printf("webview2: %s", v)
		return true, false
	}
	return installWebView2Prompt(), true
}

func installWebView2Prompt() bool {
	log.Printf("webview2: runtime missing")
	release, ok := holdWebView2Prompt()
	if !ok {
		log.Printf("webview2: another Qiao is already asking; bringing it forward")
		return false
	}
	defer release()
	// The boxes' message loops run on this thread.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	ui := currentUI()
	if !askInstallWebView2(ui) {
		log.Printf("webview2: the user quit instead of installing")
		return false
	}
	start := time.Now()
	err, cancelled := runWithProgress(ui.WebView2Installing, ui.WebView2InstallingBody, ui.WebView2Cancel, false, installWebView2)
	switch {
	case cancelled:
		log.Printf("webview2: install cancelled by the user")
		return false
	case err == nil:
		log.Printf("webview2: installed %s in %s", usableWebView2Version(), time.Since(start).Round(time.Second))
		return true
	}
	log.Printf("webview2: install failed after %s: %v", time.Since(start).Round(time.Second), err)
	return manualWebView2Install(ui)
}

// holdWebView2Prompt: one Qiao asks at a time. A second double-click while
// the box is up brings that box forward and quits.
func holdWebView2Prompt() (release func(), ok bool) {
	name, err := windows.UTF16PtrFromString(webView2PromptMutex)
	if err != nil {
		return func() {}, true
	}
	h, err := windows.CreateMutex(nil, false, name)
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		if h != 0 {
			_ = windows.CloseHandle(h)
		}
		raiseWebView2Prompt()
		return nil, false
	}
	if err != nil {
		log.Printf("webview2: prompt mutex: %v", err)
		return func() {}, true
	}
	return func() { _ = windows.CloseHandle(h) }, true
}

func raiseWebView2Prompt() {
	class, _ := windows.UTF16PtrFromString("#32770")
	title, _ := windows.UTF16PtrFromString(productDisplayName)
	hwnd, _, _ := procWV2FindWindow.Call(uintptr(unsafe.Pointer(class)), uintptr(unsafe.Pointer(title)))
	if hwnd != 0 {
		const swRestore = 9
		procWV2ShowWindowAsync.Call(hwnd, swRestore)
		procWV2SetForeground.Call(hwnd)
	}
}

func askInstallWebView2(ui uiText) bool {
	id, shown := showTaskDialog(taskDialogSpec{
		instruction: ui.WebView2AskTitle,
		content:     ui.WebView2AskBody,
		buttons: []taskDialogButtonSpec{
			{tdIDInstall, ui.WebView2Install},
			{tdIDCancel, ui.WebView2Quit},
		},
		defaultID: tdIDInstall,
	})
	if shown {
		return id == tdIDInstall
	}
	return messageBox(productDisplayName, ui.WebView2AskPlain, mbYesNo|mbIconQuestion) == idYes
}

// manualWebView2Install: the automatic install failed. Offer Microsoft's
// setup in the browser, then wait for the Runtime to appear and go on.
func manualWebView2Install(ui uiText) bool {
	id, shown := showTaskDialog(taskDialogSpec{
		instruction: ui.WebView2FailedTitle,
		content:     ui.WebView2FailedBody,
		buttons: []taskDialogButtonSpec{
			{tdIDDownload, ui.WebView2Download},
			{tdIDCancel, ui.WebView2Quit},
		},
		defaultID: tdIDDownload,
		warning:   true,
	})
	if !shown {
		if messageBox(productDisplayName, ui.WebView2FailedPlain, mbYesNo|mbIconWarning) == idYes {
			openWebView2Download()
		}
		// No box to wait in: the user opens Qiao again once it is installed.
		return false
	}
	if id != tdIDDownload {
		log.Printf("webview2: the user quit after the failed install")
		return false
	}
	waitBody := ui.WebView2WaitBody
	if !openWebView2Download() {
		waitBody = fmt.Sprintf(ui.WebView2OpenFailed, webView2SetupURL)
	}
	// Waiting on the user needs the box: without it, quit and let them
	// open Qiao again.
	err, cancelled := runWithProgress(ui.WebView2WaitTitle, waitBody, ui.WebView2Cancel, true, func(ctx context.Context) error {
		for usableWebView2Version() == "" {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(webView2ManualPollPeriod):
			}
		}
		return nil
	})
	if cancelled || err != nil {
		log.Printf("webview2: stopped waiting for a manual install")
		return false
	}
	log.Printf("webview2: installed by hand: %s", usableWebView2Version())
	return true
}

func openWebView2Download() bool {
	verb, _ := windows.UTF16PtrFromString("open")
	target, _ := windows.UTF16PtrFromString(webView2SetupURL)
	if err := windows.ShellExecute(0, verb, target, nil, nil, windows.SW_SHOWNORMAL); err != nil {
		log.Printf("webview2: open the download link: %v", err)
		return false
	}
	return true
}

// installWebView2 downloads Microsoft's bootstrapper and runs it silently.
// Without admin rights it installs for this user only, no UAC prompt.
func installWebView2(ctx context.Context) error {
	dir, err := os.MkdirTemp("", "qiao-webview2-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	setup := filepath.Join(dir, webView2SetupName)
	start := time.Now()
	if err := downloadWebView2Setup(ctx, runtimeHTTPClient, webView2SetupURL, setup); err != nil {
		return fmt.Errorf("download the setup: %w", err)
	}
	log.Printf("webview2: setup downloaded in %s", time.Since(start).Round(time.Millisecond))
	cmd := exec.Command(setup, "/silent", "/install")
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start the setup: %w", err)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	var setupErr error
	// No time limit: it fetches the whole Runtime (well over 100 MB), and on
	// a slow line it is still installing. The box has 取消.
	select {
	case setupErr = <-exited:
	case <-ctx.Done():
		return ctx.Err()
	}
	webView2TestSetupRan.Store(true)
	var exit *exec.ExitError
	if errors.As(setupErr, &exit) {
		setupErr = fmt.Errorf("setup exit code 0x%08X", uint32(exit.ExitCode()))
	}
	if setupErr != nil {
		log.Printf("webview2: %v", setupErr)
	}
	// The registry entry may come a moment after the setup exits.
	deadline := time.Now().Add(webView2AppearWait)
	for {
		if usableWebView2Version() != "" {
			return nil
		}
		if time.Now().After(deadline) {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(webView2PollInterval):
		}
	}
	if setupErr != nil {
		return setupErr
	}
	return errors.New("the setup finished but the runtime is still missing")
}

// runWithProgress runs work while a box with a moving bar and a cancel
// button is up. cancelled: the user closed the box before work was done
// (work's context is cancelled then), or the box could not be shown and
// needBox says work must not run without it.
func runWithProgress(instruction, content, cancelText string, needBox bool, work func(context.Context) error) (err error, cancelled bool) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	tdWorkDone.Store(false)
	go func() {
		e := work(ctx)
		result <- e
		tdWorkDone.Store(true)
	}()
	_, shown := showTaskDialog(taskDialogSpec{
		instruction: instruction,
		content:     content,
		buttons:     []taskDialogButtonSpec{{tdIDCancel, cancelText}},
		defaultID:   tdIDCancel,
		progress:    true,
	})
	if (shown || needBox) && !tdWorkDone.Load() {
		return nil, true
	}
	if shown || tdWorkDone.Load() {
		return <-result, false
	}
	// No box, so no 取消 either: not forever.
	select {
	case err := <-result:
		return err, false
	case <-time.After(webView2SilentInstallLimit):
		return errors.New("no progress box, and the setup is taking too long"), false
	}
}

type taskDialogButtonSpec struct {
	id    int32
	label string
}

type taskDialogSpec struct {
	instruction string
	content     string
	buttons     []taskDialogButtonSpec
	defaultID   int32
	warning     bool
	// A moving bar; the box closes by itself once tdWorkDone is set.
	progress bool
}

var (
	tdWorkDone  atomic.Bool
	tdIsMarquee atomic.Bool
	// One callback for good: syscall.NewCallback slots are never freed.
	taskDialogCallback = syscall.NewCallback(func(hwnd, msg, wParam, lParam, data uintptr) uintptr {
		switch msg {
		case tdnCreated:
			procWV2SetForeground.Call(hwnd)
			if tdIsMarquee.Load() {
				procWV2SendMessage.Call(hwnd, tdmSetProgressBarMarquee, 1, 0)
			}
		case tdnTimer:
			if tdIsMarquee.Load() && tdWorkDone.Load() {
				procWV2PostMessage.Call(hwnd, tdmClickButton, tdIDCancel, 0)
			}
		}
		return 0 // S_OK
	})
)

// showTaskDialog shows s and returns the pressed button's ID. shown is false
// when no task dialog could be shown; the caller falls back to MessageBox.
func showTaskDialog(s taskDialogSpec) (pressed int32, shown bool) {
	if procTaskDialogIndirect.Find() != nil {
		return 0, false
	}
	// comctl32 reads the strings and the button array through addresses
	// stored as integers in cfg, also from callbacks while the box is up,
	// which can move a goroutine's stack: pinned, so they sit on the heap
	// and stay put until the box is gone.
	var pin runtime.Pinner
	defer pin.Unpin()
	str := func(v string) uint64 {
		if v == "" {
			return 0
		}
		p, err := windows.UTF16PtrFromString(v)
		if err != nil {
			return 0
		}
		pin.Pin(p)
		return uint64(uintptr(unsafe.Pointer(p)))
	}
	ptrSize := int(unsafe.Sizeof(uintptr(0)))
	ids := make([]int32, len(s.buttons))
	labels := make([]uint64, len(s.buttons))
	for i, b := range s.buttons {
		ids[i] = b.id
		labels[i] = str(b.label)
	}
	buttons := encodeTaskDialogButtons(ptrSize, ids, labels)
	pin.Pin(&buttons[0])
	layout := taskDialogLayout{
		flags:           tdfAllowDialogCancellation,
		title:           str(productDisplayName),
		mainInstruction: str(s.instruction),
		content:         str(s.content),
		buttonCount:     uint32(len(s.buttons)),
		buttons:         uint64(uintptr(unsafe.Pointer(&buttons[0]))),
		defaultButton:   s.defaultID,
		callback:        uint64(taskDialogCallback),
	}
	if s.warning {
		layout.mainIcon = tdWarningIcon
	} else if mod, ok := appIconModule(); ok {
		layout.instance = uint64(mod)
		layout.mainIcon = appIconResourceID
	}
	if s.progress {
		layout.flags |= tdfShowMarqueeProgressBar | tdfCallbackTimer
	}
	cfg := encodeTaskDialogLayout(ptrSize, layout)
	pin.Pin(&cfg[0])
	tdIsMarquee.Store(s.progress)
	var button int32
	hr, _, _ := procTaskDialogIndirect.Call(
		uintptr(unsafe.Pointer(&cfg[0])),
		uintptr(unsafe.Pointer(&button)),
		0, 0,
	)
	if int32(hr) < 0 {
		log.Printf("webview2: task dialog: 0x%08X", uint32(hr))
		return 0, false
	}
	return button, true
}

// appIconModule is the exe, when it carries the app icon (dev builds may not).
func appIconModule() (windows.Handle, bool) {
	var mod windows.Handle
	if err := windows.GetModuleHandleEx(0, nil, &mod); err != nil {
		return 0, false
	}
	icon, _, _ := procWV2LoadIcon.Call(uintptr(mod), appIconResourceID)
	return mod, icon != 0
}
