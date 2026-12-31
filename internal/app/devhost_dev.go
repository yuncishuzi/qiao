//go:build !production

package app

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Dev builds only: the shell half of the debug menu (dsh-qiao-devmenu, user
// 2026-12-05). The plugin serves the page at devMenuURL; the 开发 menu opens
// it (devkeys.go). A page cannot resize its window or take a picture of
// itself, so the shell serves a small endpoint the plugin's node half calls:
//
//	POST /size {width} | {restore: true}  resize the main window (the width
//	                                     it had before the first change is
//	                                     kept for restore)
//	POST /shot {file}                    macOS: snapshot the main window's
//	                                     page into a JPEG under the debug
//	                                     log dir (devshot_darwin.go;
//	                                     WKWebView has no CDP)
//
// While the window has a debug width, rememberFrame does not save it
// (devFrameHeld), and every page load asks for a restore, so a reload, ⌘R,
// quit or a new main window does not keep the test width.
//
// Windows takes its pictures through WebView2's CDP instead: dev builds start
// WebView2 with a remote debugging port (devBrowserArgs) and pass it on as
// QIAO_DEV_CDP_PORT. Release builds have none of this (devhost_production.go).

// devMenuURL is the debug menu page the plugin serves (its row's port).
const devMenuURL = "http://127.0.0.1:5190/__qiao_dev/debug"

// devWindow is what the endpoint needs of the main window (a fake in tests).
type devWindow interface {
	Size() (int, int)
	SetSize(width, height int) application.Window
}

var (
	devHostMu     sync.Mutex
	devHostWindow devWindow
	devHostShot   func(file string) error
	// devHostSize is the main window's size before the first resize.
	devHostSize [2]int
)

// rememberDevWindow makes win the window the endpoint resizes and shoots.
// The size from before a debug resize is kept across a new main window, so
// the page's restore (sent at every page load) still finds it.
func rememberDevWindow(win *application.WebviewWindow) {
	devHostMu.Lock()
	defer devHostMu.Unlock()
	devHostWindow = win
	devHostShot = func(file string) error { return devShotWindow(win, file) }
}

// devFrameHeld says the main window has a debug width: rememberFrame does
// not save it, so a quit or relaunch in between opens at the user's size.
func devFrameHeld() bool {
	devHostMu.Lock()
	defer devHostMu.Unlock()
	return devHostSize[0] != 0
}

// devLogDir is where the debug menu keeps its records and screenshots (the
// plugin reads it as QIAO_DEBUG_LOG_DIR); /shot writes nowhere else.
var devLogDir = sync.OnceValue(func() string {
	if fi, err := os.Stat("/Volumes/Work/tmp"); err == nil && fi.IsDir() {
		return "/Volumes/Work/tmp/qiao-debug-log/desktop"
	}
	return filepath.Join(os.TempDir(), "qiao-debug-log", "desktop")
})

// insideDir says file is a path under dir (no "..", not dir itself).
func insideDir(dir, file string) bool {
	rel, err := filepath.Rel(filepath.Clean(dir), filepath.Clean(file))
	return err == nil && rel != "." && !filepath.IsAbs(rel) && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func devHostTarget() (devWindow, func(string) error) {
	devHostMu.Lock()
	defer devHostMu.Unlock()
	return devHostWindow, devHostShot
}

type devHostReply struct {
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
	OK     bool   `json:"ok,omitempty"`
	Error  string `json:"error,omitempty"`
}

// devHostHandler serves /size and /shot to callers that know token; /shot
// only writes under logDir.
func devHostHandler(token, logDir string, target func() (devWindow, func(string) error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply := func(code int, v devHostReply) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(code)
			_ = json.NewEncoder(w).Encode(v)
		}
		got := r.Header.Get("Authorization")
		if subtle.ConstantTimeCompare([]byte(got), []byte("Bearer "+token)) != 1 {
			reply(http.StatusUnauthorized, devHostReply{Error: "unauthorized"})
			return
		}
		if r.Method != http.MethodPost {
			reply(http.StatusMethodNotAllowed, devHostReply{Error: "POST only"})
			return
		}
		var body struct {
			Width   int    `json:"width"`
			Restore bool   `json:"restore"`
			File    string `json:"file"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
			reply(http.StatusBadRequest, devHostReply{Error: "bad body"})
			return
		}
		win, shot := target()
		if win == nil {
			reply(http.StatusConflict, devHostReply{Error: "主窗口还没开"})
			return
		}
		switch r.URL.Path {
		case "/size":
			width, height, err := devResize(win, body.Width, body.Restore)
			if err != nil {
				reply(http.StatusBadRequest, devHostReply{Error: err.Error()})
				return
			}
			reply(http.StatusOK, devHostReply{Width: width, Height: height})
		case "/shot":
			if body.File == "" || !filepath.IsAbs(body.File) || filepath.Ext(body.File) != ".jpg" || !insideDir(logDir, body.File) {
				reply(http.StatusBadRequest, devHostReply{Error: "file must be a .jpg under " + logDir})
				return
			}
			if err := shot(body.File); err != nil {
				reply(http.StatusInternalServerError, devHostReply{Error: err.Error()})
				return
			}
			reply(http.StatusOK, devHostReply{OK: true})
		default:
			reply(http.StatusNotFound, devHostReply{Error: "not found"})
		}
	})
}

// devResize sets the window's width (the height stays), or puts back the
// size it had before the first change.
func devResize(win devWindow, width int, restore bool) (int, int, error) {
	devHostMu.Lock()
	saved := devHostSize
	devHostMu.Unlock()
	w, h := win.Size()
	if restore {
		if saved[0] == 0 {
			return w, h, nil
		}
		win.SetSize(saved[0], saved[1])
		devHostMu.Lock()
		devHostSize = [2]int{}
		devHostMu.Unlock()
		return saved[0], saved[1], nil
	}
	if width < 320 || width > 4000 {
		return 0, 0, errors.New("width must be 320–4000")
	}
	if saved[0] == 0 {
		devHostMu.Lock()
		devHostSize = [2]int{w, h}
		devHostMu.Unlock()
	}
	win.SetSize(width, h)
	return width, h, nil
}

var (
	devHostOnce sync.Once
	devHostVars []string
)

// devHostEnv serves the endpoint once per shell and returns the variables
// that tell dsh-qiao-devmenu where it is (and, on Windows, WebView2's CDP
// port).
func devHostEnv() []string {
	devHostOnce.Do(func() {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			log.Printf("dev host: listen: %v", err)
			return
		}
		buf := make([]byte, 24)
		if _, err := rand.Read(buf); err != nil {
			log.Printf("dev host: token: %v", err)
			_ = ln.Close()
			return
		}
		token := hex.EncodeToString(buf)
		srv := &http.Server{Handler: devHostHandler(token, devLogDir(), devHostTarget), ReadHeaderTimeout: 10 * time.Second}
		go func() {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("dev host: serve: %v", err)
			}
		}()
		devHostVars = []string{
			"QIAO_DEV_HOST=http://" + ln.Addr().String(),
			"QIAO_DEV_HOST_TOKEN=" + token,
			"QIAO_DEBUG_LOG_DIR=" + devLogDir(),
		}
		if port := devCDPPort(); port > 0 {
			devHostVars = append(devHostVars, "QIAO_DEV_CDP_PORT="+strconv.Itoa(port))
		}
	})
	return devHostVars
}

var devCDPPort = sync.OnceValue(func() int {
	if !devCDPWanted {
		return 0
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
})

// devBrowserArgs turns on WebView2's CDP for the main window's environment
// (Windows dev builds; the debug menu's screenshots).
func devBrowserArgs() []string {
	if port := devCDPPort(); port > 0 {
		return []string{"--remote-debugging-port=" + strconv.Itoa(port)}
	}
	return nil
}

// openDevMenu opens the debug menu page in the default browser.
func openDevMenu() {
	app := application.Get()
	if app == nil {
		return
	}
	if err := app.Browser.OpenURL(devMenuURL); err != nil {
		log.Printf("dev menu: open %s: %v", devMenuURL, err)
	}
}
