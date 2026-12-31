package app

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// The quick box's key (设置 → 快捷键 「快捷输入」, user 12-21). Three kinds:
//
//   - a shortcut, in Wails' accelerator syntax ("Option+Space"),
//     registered with application.GlobalShortcut;
//   - one modifier on its own: right Option (the default), right Command or
//     Fn (🌐). No hot key can be one modifier, so quick_darwin.go watches
//     the modifier changes (quickSolo has the rules);
//   - off.
//
// Which one: QIAO_QUICK_KEY first (as before), then the one picked in the
// settings (shell-prefs.json "quick-key", one per computer, like 界面大小),
// then the default. The settings row changes it with the message
// qiao:quick-key:<key | default | off>; qiao:quick-key:check only writes the
// status again (what macOS does with Fn may have changed). The shell then
// binds the new key at once (no restart) and writes quick-key.json for the
// row: the key in use, where it came from, whether it could be registered.
// The row reads that file through dsh-qiao-settings (QIAO_QUICK_KEY_FILE).
const (
	shellPrefQuickKey     = "quick-key"
	quickKeyMessagePrefix = "qiao:quick-key:"
	quickKeyStatusName    = "quick-key.json"
	// Values of the message (and of the pref, but check).
	quickKeyDefault = "default"
	quickKeyOff     = "off"
	quickKeyCheck   = "check"
	// pause / resume: the row is recording a key; the key in use is let go
	// meanwhile (else pressing it opens the box instead of being recorded),
	// for quickKeyPauseMax at most (a page closed while recording).
	quickKeyPause    = "pause"
	quickKeyResume   = "resume"
	quickKeyPauseMax = 30 * time.Second
	// The modifiers that can be the key on their own.
	quickSoloRightOption  = "RightOption"
	quickSoloRightCommand = "RightCommand"
	quickSoloFn           = "Fn"
	// quickDoubleTap: a second tap this soon after the first one's release
	// starts a hands-free recording (quickPanel.tappedLocked).
	quickDoubleTap = 300 * time.Millisecond
	// quickTalkMax: hands-free listening ends by then (the page ends it at
	// its TALK_TOTAL_MS, 10 min; the shell stops treating presses as its end
	// a little later).
	quickTalkMax = 10*time.Minute + 5*time.Second
)

// quickKey is a parsed key: one of Accel, Solo or Off.
type quickKey struct {
	Accel string // canonical accelerator: modifiers ⌃⌥⇧⌘ in that order, then the key
	Solo  string // quickSoloRightOption, quickSoloRightCommand or quickSoloFn
	Off   bool
}

func (k quickKey) String() string {
	switch {
	case k.Off:
		return quickKeyOff
	case k.Solo != "":
		return k.Solo
	}
	return k.Accel
}

// quickKeyLabel is the key as people read it on a Mac keyboard: "右侧 ⌥ Option",
// "⌥ Space"; "" when it is off.
func quickKeyLabel(k quickKey) string {
	switch {
	case k.Off:
		return ""
	case k.Solo == quickSoloRightOption:
		return "右侧 ⌥ Option"
	case k.Solo == quickSoloRightCommand:
		return "右侧 ⌘ Command"
	case k.Solo != "":
		return k.Solo
	}
	parts := strings.Split(k.Accel, "+")
	for i, p := range parts {
		if s := map[string]string{"Ctrl": "⌃", "Option": "⌥", "Shift": "⇧", "Cmd": "⌘"}[p]; s != "" {
			parts[i] = s
		}
	}
	return strings.Join(parts, " ")
}

// quickKeyModifiers: accelerator modifier names → the canonical one, in the
// order they are written.
var quickKeyModifiers = map[string]string{
	"ctrl": "Ctrl", "control": "Ctrl",
	"option": "Option", "alt": "Option", "opt": "Option", "optionoralt": "Option",
	"shift": "Shift", "cmd": "Cmd", "command": "Cmd", "cmdorctrl": "Cmd", "super": "Cmd",
}

var quickKeyModifierOrder = []string{"Ctrl", "Option", "Shift", "Cmd"}

// quickKeyNames: the keys other than letters, digits and F-keys a shortcut
// may end in (lower case → as written).
var quickKeyNames = map[string]string{
	"space": "Space", "tab": "Tab", "return": "Return", "enter": "Return", "backspace": "Backspace", "delete": "Delete",
	"left": "Left", "right": "Right", "up": "Up", "down": "Down", "home": "Home", "end": "End",
	"page up": "Page Up", "pageup": "Page Up", "page down": "Page Down", "pagedown": "Page Down",
	"=": "=", "-": "-", "[": "[", "]": "]", "'": "'", ";": ";", "\\": "\\", ",": ",", ".": ".", "/": "/", "`": "`",
}

// quickKeyTypes: key (as parseQuickKey writes it) types a character with
// Option: a letter, a digit or a punctuation key (Space aside: ⌥Space types
// nothing special).
func quickKeyTypes(key string) bool {
	if len(key) != 1 {
		return false
	}
	c := key[0]
	return c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("=-[]';\\,./`", c) >= 0
}

// quickFKey reports whether k is F1..F20.
func quickFKey(k string) bool {
	if len(k) < 2 || len(k) > 3 || (k[0] != 'f' && k[0] != 'F') {
		return false
	}
	n := 0
	for _, c := range k[1:] {
		if c < '0' || c > '9' {
			return false
		}
		n = n*10 + int(c-'0')
	}
	return n >= 1 && n <= 20
}

// parseQuickKey reads a key as the settings row or QIAO_QUICK_KEY give it.
// A shortcut needs a modifier other than Shift (a bare or shifted letter would
// be taken from everything the user types), except an F-key.
func parseQuickKey(s string) (quickKey, bool) {
	s = strings.TrimSpace(s)
	switch strings.ToLower(strings.ReplaceAll(s, " ", "")) {
	case "":
		return quickKey{}, false
	case quickKeyOff:
		return quickKey{Off: true}, true
	case "rightoption", "rightalt", "ralt":
		return quickKey{Solo: quickSoloRightOption}, true
	case "rightcommand", "rightcmd", "rcmd":
		return quickKey{Solo: quickSoloRightCommand}, true
	case "fn", "globe":
		return quickKey{Solo: quickSoloFn}, true
	}
	parts := strings.Split(s, "+")
	mods := map[string]bool{}
	for _, p := range parts[:len(parts)-1] {
		m, ok := quickKeyModifiers[strings.ToLower(strings.TrimSpace(p))]
		if !ok {
			return quickKey{}, false
		}
		mods[m] = true
	}
	raw := strings.TrimSpace(parts[len(parts)-1])
	low := strings.ToLower(raw)
	var key string
	switch {
	case len(low) == 1 && (low[0] >= 'a' && low[0] <= 'z' || low[0] >= '0' && low[0] <= '9'):
		key = strings.ToUpper(low)
	case quickFKey(low):
		key = strings.ToUpper(low)
	case quickKeyNames[low] != "":
		key = quickKeyNames[low]
	default:
		return quickKey{}, false
	}
	if !quickFKey(low) && (len(mods) == 0 || len(mods) == 1 && mods["Shift"]) {
		return quickKey{}, false
	}
	// Option (and Shift) with a key that types something types a special
	// character (⌥E, ⌥-): as a shortcut it would take that away.
	if mods["Option"] && !mods["Ctrl"] && !mods["Cmd"] && quickKeyTypes(key) {
		return quickKey{}, false
	}
	out := make([]string, 0, len(mods)+1)
	for _, m := range quickKeyModifierOrder {
		if mods[m] {
			out = append(out, m)
		}
	}
	return quickKey{Accel: strings.Join(append(out, key), "+")}, true
}

// resolveQuickKey picks the key: QIAO_QUICK_KEY, then the settings' one,
// then the default. source says which ("env", "user", "default"). A value
// that does not parse is passed over.
func resolveQuickKey(env, pref string) (quickKey, string) {
	if k, ok := parseQuickKey(env); ok {
		return k, "env"
	} else if strings.TrimSpace(env) != "" {
		log.Printf("quick: QIAO_QUICK_KEY %q is not a key; using the settings' one", env)
	}
	if pref != quickKeyDefault {
		if k, ok := parseQuickKey(pref); ok {
			return k, "user"
		}
	}
	k, _ := parseQuickKey(quickShortcut)
	return k, "default"
}

// parseQuickKeyMessage reads qiao:quick-key:<value>. value is canonical
// (a key as parseQuickKey writes it), or default, off or check.
func parseQuickKeyMessage(message string) (value string, ok bool) {
	v, found := strings.CutPrefix(message, quickKeyMessagePrefix)
	if !found {
		return "", false
	}
	switch v {
	case quickKeyDefault, quickKeyCheck, quickKeyPause, quickKeyResume:
		return v, true
	}
	k, ok := parseQuickKey(v)
	if !ok {
		return "", false
	}
	return k.String(), true
}

// quickKeyStatus is quick-key.json, for the settings row.
type quickKeyStatus struct {
	// Available: this build has the quick box (macOS, desktopToolsOn).
	Available bool   `json:"available"`
	Key       string `json:"key"`     // in use: a key as parseQuickKey writes it, or off
	Default   string `json:"default"` // the default key
	Source    string `json:"source"`  // env (QIAO_QUICK_KEY: the row cannot change it), user, default
	// Error: the key is not working: "taken" (another app has the shortcut,
	// or macOS refused it), "unwatched" (a modifier key could not be watched).
	Error string `json:"error,omitempty"`
	// Fn: what macOS does with Fn / 🌐 (System Settings → Keyboard): input
	// (switch the input source), emoji, dictation; empty for nothing or
	// unknown. Any of them happens along with the quick box.
	Fn string `json:"fn,omitempty"`
}

// quickKeyStatusFile overrides quickKeyStatusPath (tests).
var quickKeyStatusFile string

func quickKeyStatusPath() string {
	if quickKeyStatusFile != "" {
		return quickKeyStatusFile
	}
	return filepath.Join(localDataDir(), quickKeyStatusName)
}

func writeQuickKeyStatus(s quickKeyStatus) {
	b, err := json.Marshal(s)
	if err == nil {
		err = os.MkdirAll(filepath.Dir(quickKeyStatusPath()), 0o755)
	}
	if err == nil {
		err = writeFileAtomic(quickKeyStatusPath(), string(b), 0o600)
	}
	if err != nil {
		log.Printf("quick: key status: %v", err)
	}
}

// quickBinding is the key bound now.
var quickBinding struct {
	mu          sync.Mutex
	app         *application.App
	bound       quickKey // zero: nothing bound
	err         string
	pausedUntil time.Time
	pauseGen    int
}

// currentQuickKey is the key that should be bound now.
func currentQuickKey() (quickKey, string) {
	return resolveQuickKey(os.Getenv("QIAO_QUICK_KEY"), cachedShellPref(shellPrefQuickKey))
}

// applyQuickKey binds the key that should be bound (the old one let go
// first) and writes the status. Not on the main thread.
func applyQuickKey() {
	quickBinding.mu.Lock()
	defer quickBinding.mu.Unlock()
	key, source := currentQuickKey()
	box, app := quickBox, quickBinding.app
	st := quickKeyStatus{Available: desktopToolsOn && quickSupported, Key: key.String(), Default: quickShortcut, Source: source, Fn: quickFnUsage()}
	if box == nil || app == nil {
		writeQuickKeyStatus(st)
		return
	}
	want := key
	if time.Now().Before(quickBinding.pausedUntil) {
		want = quickKey{} // recording a key in the settings
	}
	if want != quickBinding.bound || quickBinding.err != "" {
		unbindQuickKey(app, quickBinding.bound)
		quickBinding.bound, quickBinding.err = want, ""
		if want != (quickKey{}) {
			quickBinding.err = bindQuickKey(app, box, want)
		}
	}
	st.Error = quickBinding.err
	writeQuickKeyStatus(st)
}

// pauseQuickKey lets the key go while the row records one (on), or binds it
// again (off). A pause ends by itself after quickKeyPauseMax.
func pauseQuickKey(on bool) {
	quickBinding.mu.Lock()
	quickBinding.pauseGen++
	gen := quickBinding.pauseGen
	if on {
		quickBinding.pausedUntil = time.Now().Add(quickKeyPauseMax)
		time.AfterFunc(quickKeyPauseMax, func() {
			quickBinding.mu.Lock()
			still := quickBinding.pauseGen == gen
			quickBinding.mu.Unlock()
			if still {
				applyQuickKey()
			}
		})
	} else {
		quickBinding.pausedUntil = time.Time{}
	}
	quickBinding.mu.Unlock()
}

func bindQuickKey(app *application.App, box *quickPanel, key quickKey) string {
	switch {
	case key.Off:
		log.Printf("quick: key off")
	case key.Solo != "":
		if !startQuickSolo(key.Solo, box) {
			log.Printf("quick: key %s cannot be watched", key.Solo)
			return "unwatched"
		}
		log.Printf("quick: key %s", key.Solo)
	default:
		setQuickHoldKey(key.Accel)
		if err := app.GlobalShortcut.Register(key.Accel, box.onShortcut); err != nil {
			log.Printf("quick: shortcut %s: %v", key.Accel, err)
			return "taken"
		}
		log.Printf("quick: shortcut %s", key.Accel)
	}
	return ""
}

func unbindQuickKey(app *application.App, key quickKey) {
	switch {
	case key.Solo != "":
		stopQuickSolo()
	case key.Accel != "":
		if app.GlobalShortcut.IsRegistered(key.Accel) {
			if err := app.GlobalShortcut.Unregister(key.Accel); err != nil {
				log.Printf("quick: let go of %s: %v", key.Accel, err)
			}
		}
	}
}

// The row's messages are taken one after another, in the order sent (a
// pause must not come after the resume that ends it).
var (
	quickKeyQueue  = make(chan string, 16)
	quickKeyWorker sync.Once
)

// queueQuickKey takes the settings row's message (from the message handler:
// never waits).
func queueQuickKey(value string) {
	quickKeyWorker.Do(func() {
		go func() {
			for v := range quickKeyQueue {
				setQuickKey(v)
			}
		}()
	})
	select {
	case quickKeyQueue <- value:
	default:
		log.Printf("quick: key message %q dropped (too many)", value)
	}
}

// setQuickKey is the settings row's message.
func setQuickKey(value string) {
	switch value {
	case quickKeyCheck:
	case quickKeyPause:
		pauseQuickKey(true)
	case quickKeyResume:
		pauseQuickKey(false)
	default:
		storeShellPref(shellPrefQuickKey, value)
		pauseQuickKey(false) // a key picked: recording is over
	}
	applyQuickKey()
}
