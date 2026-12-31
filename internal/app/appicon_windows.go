//go:build windows

package app

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

// Windows (appicon.go): every Qiao window's icon (WM_SETICON, big and small;
// the taskbar button follows), and the icon of the shortcuts Qiao looks after:
// its desktop and Start menu ones (qiaoShortcutPaths) and whatever pinned to
// the taskbar or Start points at qiao.exe (shortcutIconDirs). Those get
// IconLocation = the cached .ico, or qiao.exe,0 again for the default icon.
// The exe's own icon is never changed.
const (
	appIconSupported = true
	appIconFileExt   = ".ico"
	// shellPrefShortcutIcon is the IconLocation last written to the shortcuts,
	// so a launch only starts PowerShell when that has to change.
	shellPrefShortcutIcon = "app-icon-shortcuts"
)

// The icons on the windows now: ours (destroyed when replaced) or the exe's
// (shared, never destroyed; small 0 = Windows scales the big one, as Wails
// leaves it).
var (
	appIconBig    atomic.Uintptr
	appIconSmall  atomic.Uintptr
	appIconCustom atomic.Bool
)

func init() {
	appIconWndProc = appIconShowHook
}

func setPlatformAppIcon(spec appIconSpec, file string) error {
	var big, small w32.HICON
	if spec.Default {
		big = w32.LoadIconWithResourceID(w32.GetModuleHandle(""), 3)
	} else {
		data, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		if big, err = w32.CreateLargeHIconFromImage(data); err != nil || big == 0 {
			return fmt.Errorf("large icon from %s: %v", file, err)
		}
		if small, err = w32.CreateSmallHIconFromImage(data); err != nil || small == 0 {
			w32.DestroyIcon(big)
			return fmt.Errorf("small icon from %s: %v", file, err)
		}
	}
	wasCustom := appIconCustom.Load()
	oldBig, oldSmall := appIconBig.Swap(uintptr(big)), appIconSmall.Swap(uintptr(small))
	appIconCustom.Store(!spec.Default)
	for _, hwnd := range qiaoTopWindows() {
		setWindowIcons(hwnd, big, small)
	}
	if wasCustom {
		if oldBig != 0 {
			w32.DestroyIcon(w32.HICON(oldBig))
		}
		if oldSmall != 0 {
			w32.DestroyIcon(w32.HICON(oldSmall))
		}
	}
	go syncShortcutIcons()
	return nil
}

func setWindowIcons(hwnd w32.HWND, big, small w32.HICON) {
	w32.SendMessage(hwnd, w32.WM_SETICON, w32.ICON_BIG, uintptr(big))
	w32.SendMessage(hwnd, w32.WM_SETICON, w32.ICON_SMALL, uintptr(small))
}

// appIconShowHook gives a window made after the icon changed the chosen icon
// as it first shows (Wails sets the exe's while making it).
func appIconShowHook(hwnd uintptr, msg uint32, wParam, _ uintptr) (uintptr, bool) {
	if msg != w32.WM_SHOWWINDOW || wParam == 0 || !appIconCustom.Load() {
		return 0, false
	}
	big := w32.HICON(appIconBig.Load())
	if big != 0 && w32.HICON(w32.SendMessage(w32.HWND(hwnd), w32.WM_GETICON, w32.ICON_BIG, 0)) != big {
		setWindowIcons(w32.HWND(hwnd), big, w32.HICON(appIconSmall.Load()))
	}
	return 0, false
}

// qiaoTopWindows lists this process's Wails windows (hidden ones too).
func qiaoTopWindows() []w32.HWND {
	enumWindowsMu.Lock()
	defer enumWindowsMu.Unlock()
	enumWindowsOut = nil
	w32.EnumWindows(enumWindowsCB, 0)
	out := enumWindowsOut
	enumWindowsOut = nil
	return out
}

// One callback for good: syscall.NewCallback slots are never freed.
var (
	enumWindowsMu  sync.Mutex
	enumWindowsOut []w32.HWND
	enumWindowsCB  = syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		var owner uint32
		if _, err := windows.GetWindowThreadProcessId(windows.HWND(hwnd), &owner); err == nil && owner == uint32(os.Getpid()) {
			if w32.GetClassName(w32.HWND(hwnd)) == wailsWindowClass {
				enumWindowsOut = append(enumWindowsOut, w32.HWND(hwnd))
			}
		}
		return 1
	})
)

// wailsWindowClass is Wails' default WndClass (application.Options leaves it).
const wailsWindowClass = "WailsWebviewWindow"

// startAppIcon puts the stored icon on at launch: on the windows as they
// show, and on the shortcuts if they still carry another one.
func startAppIcon() {
	go refreshAppIcon("launch")
}

// appIconShortcutLocation is the IconLocation for a shortcut to exe: the
// cached .ico of the chosen icon, else the exe's own.
func appIconShortcutLocation(exe string) string {
	spec := storedAppIconSpec()
	if spec.Default {
		return exe + ",0"
	}
	file, err := ensureAppIconFile(spec, appIconFileExt)
	if err != nil {
		log.Printf("app icon: %v", err)
		return exe + ",0"
	}
	return file + ",0"
}

// shortcutIconDirs are where shortcuts to qiao.exe may be: the desktop, Start
// menu programs, and what is pinned to the taskbar and Start.
func shortcutIconDirs() []string {
	var dirs []string
	if desktop, err := userDesktopDir(); err == nil {
		dirs = append(dirs, desktop)
	}
	if p, err := windows.KnownFolderPath(windows.FOLDERID_Programs, 0); err == nil {
		dirs = append(dirs, p)
	}
	if p, err := windows.KnownFolderPath(windows.FOLDERID_RoamingAppData, 0); err == nil {
		dirs = append(dirs, filepath.Join(p, `Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar`))
		dirs = append(dirs, filepath.Join(p, `Microsoft\Internet Explorer\Quick Launch\User Pinned\StartMenu`))
	}
	return dirs
}

var shortcutIconMu sync.Mutex

// syncShortcutIcons points the shortcuts to qiao.exe at the chosen icon. It
// reads the choice afresh, so a run that waited behind another writes the
// latest one.
//
// PowerShell only starts when the icon changed since the shortcuts were last
// written (app-icon-shortcuts), or when a shortcut to qiao.exe carries another
// icon (staleShortcutIcons, read in Go: one pinned to the taskbar after the
// icon was picked has none). If any shortcut could not be saved, nothing is
// recorded and nothing deleted: the next launch tries again. Cached icons go
// only two generations later (the current one and the one before stay), so a
// copy of a shortcut Qiao does not know about keeps its icon one change longer.
func syncShortcutIcons() {
	shortcutIconMu.Lock()
	defer shortcutIconMu.Unlock()
	exe := installExePath()
	loc := appIconShortcutLocation(exe)
	dirs := shortcutIconDirs()
	written := cachedShellPref(shellPrefShortcutIcon)
	isDefault := sameWinPath(loc, exe+",0")
	if written == loc || (written == "" && isDefault) {
		if n := staleShortcutIcons(exe, loc, dirs); n == 0 {
			storeShellPref(shellPrefShortcutIcon, loc)
			return
		} else {
			log.Printf("app icon: %d shortcut(s) to %s carry another icon", n, exe)
		}
	}
	if err := setShortcutIcons(exe, loc, dirs); err != nil {
		log.Printf("app icon: shortcuts: %v (trying again next launch)", err)
		return
	}
	storeShellPref(shellPrefShortcutIcon, loc)
	notifyShellIconsChanged()
	pruneAppIconFiles(cachedIconName(loc), cachedIconName(written))
	log.Printf("app icon: shortcuts now %s", loc)
}

// cachedIconName is the file name of an IconLocation in the icon cache, ""
// for anything else (the exe's own icon).
func cachedIconName(loc string) string {
	path, _ := splitIconLocation(loc)
	if path == "" || !sameWinPath(filepath.Dir(path), appIconDir()) {
		return ""
	}
	return filepath.Base(path)
}

// setShortcutIcons sets IconLocation on every .lnk under dirs whose target is
// exe and whose icon is not loc already. It fails (exit 1) when any of those
// could not be saved; a link that cannot be read is someone else's and is
// skipped.
func setShortcutIcons(exe, loc string, dirs []string) error {
	quoted := make([]string, len(dirs))
	for i, d := range dirs {
		quoted[i] = psSingle(d)
	}
	ps := fmt.Sprintf(
		`$exe = %s; $loc = %s; $failed = 0; $sh = New-Object -ComObject WScript.Shell; `+
			`foreach ($d in @(%s)) { if (Test-Path -LiteralPath $d) { foreach ($f in @(Get-ChildItem -LiteralPath $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue)) { `+
			`$l = $null; try { $l = $sh.CreateShortcut($f.FullName) } catch {}; `+
			`if ($l -ne $null -and $l.TargetPath -ieq $exe -and $l.IconLocation -ne $loc) { try { $l.IconLocation = $loc; $l.Save() } catch { $failed++; [Console]::Error.WriteLine($f.FullName + ': ' + $_) } } } } }; `+
			`if ($failed -gt 0) { exit 1 }`,
		psSingle(exe), psSingle(loc), strings.Join(quoted, ","),
	)
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps)
	cmd.SysProcAttr = hiddenProcAttr(0)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

var procSHChangeNotify = windows.NewLazySystemDLL("shell32.dll").NewProc("SHChangeNotify")

// notifyShellIconsChanged asks Explorer to redraw icons
// (SHCNE_ASSOCCHANGED, SHCNF_IDLIST).
func notifyShellIconsChanged() {
	const shcneAssocChanged = 0x08000000
	_, _, _ = procSHChangeNotify.Call(shcneAssocChanged, 0, 0, 0)
}
