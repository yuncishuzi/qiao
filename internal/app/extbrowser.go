package app

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The external browser (外置浏览器: BrowserSkill in the user's own Chrome or
// Edge, through the bsk CLI) is opt-in since 2026-12: the built-in sidebar
// browser does web work by default on macOS and Windows, and a component a new
// user never asked for only showed up as a yellow dot on 扩展 while it
// downloaded. The switch on the 扩展 page's card posts
// qiao:external-browser:on|off; the choice is kept per computer in
// shell-prefs.json (the bsk CLI is per computer too).
//
// Off: no bsk download (client start, first-install window), no QIAO_BSK_PATH,
// so the browser-skill row and its bsk_* tools are not loaded. On: the CLI
// downloads in the background and the row is enabled from the next dsh start.

const (
	externalBrowserPref       = "externalBrowser"
	externalBrowserOnMessage  = "qiao:external-browser:on"
	externalBrowserOffMessage = "qiao:external-browser:off"
)

// BrowserSkill's ids in the Chrome Web Store and Edge Add-ons, as in
// plugins/browser-skill/qiao-browser.mjs.
var browserSkillExtensionIDs = []string{"hhcmgoofomhgciiibhipgmgkgnoenaoi", "emacgiaaaiojkkpkddmmdfhmokgmnikg"}

// externalBrowserMu serialises the first-use decision with the switch.
var externalBrowserMu sync.Mutex

// externalBrowserOn reports whether the external browser is on for this
// computer. With no choice stored yet it decides once (externalBrowserInUse)
// and stores the answer, so a later change on disk never flips it.
func externalBrowserOn() bool {
	externalBrowserMu.Lock()
	defer externalBrowserMu.Unlock()
	switch cachedShellPref(externalBrowserPref) {
	case "on":
		return true
	case "off":
		return false
	}
	on := externalBrowserInUse()
	storeShellPref(externalBrowserPref, onOff(on))
	log.Printf("external browser: no choice stored, set to %s", onOff(on))
	return on
}

func onOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}

// externalBrowserInUse is the migration rule for computers that ran Qiao
// before the switch existed: on when the bsk CLI is installed (Qiao fetched it
// and so offered the external browser) and the BrowserSkill extension is in a
// Chrome or Edge profile (the user installed it; Qiao never does), or the
// profiles cannot be read and it may be. Everyone else — a new install, or a
// user who never installed the extension — starts with it off.
func externalBrowserInUse() bool {
	if !bskHadInstall() {
		return false
	}
	return browserSkillInstalled(browserProfileRoots()) != extensionAbsent
}

// bskLayoutStatePath is the Windows layout record (layout.json) and bskOldDir
// the old single folder's bsk (%APPDATA%\Qiao\bsk), set by
// extbrowser_windows.go; empty elsewhere (macOS keeps one folder). Tests
// replace them.
var (
	bskLayoutStatePath = func() string { return "" }
	bskOldDir          = func() string { return "" }
)

// bskHadInstall reports whether this computer had the bsk CLI before the
// switch existed. Besides the CLI in its place, a Windows upgrade may be in
// the middle of the layout move (feat/win-layout): bsk still in the old
// %APPDATA%\Qiao, or recorded as moved or left behind (a running daemon held
// bsk.exe, and the leftover folder is deleted later). Without these the first
// start would store off for good and a user of the external browser would
// lose it; with them it stays on and the CLI downloads again.
func bskHadInstall() bool {
	if bskPresent(bskDir()) {
		return true
	}
	if old := bskOldDir(); old != "" && bskPresent(old) {
		return true
	}
	path := bskLayoutStatePath()
	if path == "" {
		return false
	}
	st, err := readLayoutState(path)
	if err != nil {
		return false
	}
	if step := st.Steps[bskDirName]; step == stepLeft || step == stepMoved {
		return true
	}
	return st.From != "" && bskPresent(filepath.Join(st.From, bskDirName))
}

type extensionPresence int

const (
	extensionAbsent extensionPresence = iota
	extensionFound
	extensionUnknown
)

// browserProfileRoots are Chrome's and Edge's user-data folders (tests
// replace it).
var browserProfileRoots = func() []string {
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		support := filepath.Join(home, "Library", "Application Support")
		return []string{filepath.Join(support, "Google", "Chrome"), filepath.Join(support, "Microsoft Edge")}
	case "windows":
		local := os.Getenv("LOCALAPPDATA")
		if local == "" {
			local = filepath.Join(home, "AppData", "Local")
		}
		return []string{filepath.Join(local, "Google", "Chrome", "User Data"), filepath.Join(local, "Microsoft", "Edge", "User Data")}
	}
	return nil
}

// browserSkillInstalled looks for the extension in the Default and Profile *
// folders under each root, like qiao-browser.mjs hasExtension.
func browserSkillInstalled(roots []string) extensionPresence {
	unknown := false
	for _, root := range roots {
		entries, err := os.ReadDir(root)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				unknown = true
			}
			continue
		}
		for _, e := range entries {
			if !e.IsDir() || (e.Name() != "Default" && !strings.HasPrefix(e.Name(), "Profile ")) {
				continue
			}
			for _, id := range browserSkillExtensionIDs {
				if pathExists(filepath.Join(root, e.Name(), "Extensions", id)) {
					return extensionFound
				}
			}
		}
	}
	if unknown {
		return extensionUnknown
	}
	return extensionAbsent
}

// setExternalBrowser stores the switch. On starts the download (the row is
// enabled from the next dsh start); off cancels a download in progress.
func setExternalBrowser(on bool) {
	externalBrowserMu.Lock()
	storeShellPref(externalBrowserPref, onOff(on))
	externalBrowserMu.Unlock()
	log.Printf("external browser: turned %s", onOff(on))
	if on {
		fetchBSKInBackground(context.Background())
	} else {
		bskFetchMu.Lock()
		if bskFetchCancel != nil {
			bskFetchCancel()
		}
		bskFetchMu.Unlock()
	}
	writeExternalBrowserStatus()
}

// externalBrowserStatus is what the 扩展 page's card reads live
// (QIAO_EXTERNAL_BROWSER_FILE): the switch, the background download and the
// CLI on disk. Whether this dsh start has the row is QIAO_BSK_PATH.
type externalBrowserStatus struct {
	On        bool   `json:"on"`
	Fetching  bool   `json:"fetching"`
	Installed bool   `json:"installed"`
	Error     string `json:"error,omitempty"`
	At        string `json:"at,omitempty"`
}

// externalBrowserFile overrides the status file's location (tests).
var externalBrowserFile string

func externalBrowserStatusFile() string {
	if externalBrowserFile != "" {
		return externalBrowserFile
	}
	if p := strings.TrimSpace(os.Getenv("QIAO_EXTERNAL_BROWSER_FILE")); p != "" {
		return p
	}
	return filepath.Join(installDir(), "external-browser.json")
}

func currentExternalBrowserStatus() externalBrowserStatus {
	st := externalBrowserStatus{
		On:        externalBrowserOn(),
		Fetching:  bskFetching.Load(),
		Installed: bskPresent(bskDir()),
	}
	if st.On && !st.Installed && !st.Fetching {
		bskFetchMu.Lock()
		st.Error = bskFetchErr
		bskFetchMu.Unlock()
		if st.Error == "" && bskBase() == "" {
			st.Error = "这个版本没有浏览器组件的下载地址"
		}
	}
	return st
}

var externalBrowserWriteMu sync.Mutex

func writeExternalBrowserStatus() {
	st := currentExternalBrowserStatus()
	st.At = time.Now().UTC().Format(time.RFC3339)
	b, err := json.Marshal(st)
	if err != nil {
		return
	}
	externalBrowserWriteMu.Lock()
	defer externalBrowserWriteMu.Unlock()
	path := externalBrowserStatusFile()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		log.Printf("external browser status: %v", err)
		return
	}
	// Atomic: the card reads it every second or two while a download runs.
	if err := writeFileAtomic(path, string(append(b, '\n')), 0o644); err != nil {
		log.Printf("external browser status: %v", err)
	}
}

// externalBrowserEnv names the status file for dsh-qiao-extensions.
func externalBrowserEnv() []string {
	writeExternalBrowserStatus()
	return []string{"QIAO_EXTERNAL_BROWSER_FILE=" + externalBrowserStatusFile()}
}

// The background bsk download: one at a time per Qiao process (the switch and
// every dsh start ask for it).
var (
	bskFetching    atomic.Bool
	bskFetchMu     sync.Mutex
	bskFetchCancel context.CancelFunc
	bskFetchErr    string
)

// bskRetryDelays spaces the background bsk download's retries; after the last
// one the next launch (or turning the switch off and on) tries again.
var bskRetryDelays = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute}

// fetchBSKInBackground starts installing the bsk CLI when the external browser
// is on, unless it is installed or an install is already running. It reports
// nothing on the prep screen.
func fetchBSKInBackground(parent context.Context) {
	if !bskMissing() {
		return
	}
	if !bskFetching.CompareAndSwap(false, true) {
		return
	}
	ctx, cancel := context.WithCancel(parent)
	bskFetchMu.Lock()
	bskFetchCancel = cancel
	bskFetchErr = ""
	bskFetchMu.Unlock()
	writeExternalBrowserStatus()
	go func() {
		defer func() {
			cancel()
			bskFetchMu.Lock()
			bskFetchCancel = nil
			bskFetchMu.Unlock()
			bskFetching.Store(false)
			writeExternalBrowserStatus()
		}()
		for attempt := 0; ; attempt++ {
			err := ensureBSK(ctx, nil)
			if err == nil {
				noteInstallSizeChanged()
				return
			}
			log.Printf("bsk: %v", err)
			if ctx.Err() != nil || !externalBrowserOn() {
				return
			}
			bskFetchMu.Lock()
			bskFetchErr = err.Error()
			bskFetchMu.Unlock()
			if attempt >= len(bskRetryDelays) {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(bskRetryDelays[attempt]):
			}
		}
	}()
}

// readExternalBrowserStatus reads the status file; missing or unreadable is
// the zero value.
func readExternalBrowserStatus() externalBrowserStatus {
	var st externalBrowserStatus
	if b, err := os.ReadFile(externalBrowserStatusFile()); err == nil {
		_ = json.Unmarshal(b, &st)
	}
	return st
}
