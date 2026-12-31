package app

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// The computer-use pointer. While an Agent operates another app (dsh-cua,
// and Qiao's desktop tool on top of it), a pointer glides to where it acts
// and a bubble beside it says what it is doing; while the model thinks, the
// pointer breathes in place with 「在想下一步…」. Watching it, the wait reads
// shorter (user 2026-12-17).
//
// dsh-qiao-desktop sends the events (dsh-cua's cua/operation-prepare, its own
// step lines, the model's steps) to this loopback endpoint. The shell draws
// them in one click-through, non-activating panel above every window: the
// operated app stays in front (dsh-cua's real mouse needs that) and dsh-cua's
// hit test ignores an input-transparent window. dsh's own pointer
// (dsh-cua-animations) is off in qiao.patch.yml: it cannot show words, and it
// holds every input until its animation has played. macOS, with the desktop
// tool (desktopToolsOn); Windows next (pointerWindowRect has no Windows half yet).

// pointerEvent is one line from dsh-qiao-desktop.
type pointerEvent struct {
	Kind    string   `json:"kind"`              // op (an input is about to go out), say (bubble text), think, done
	Session string   `json:"session,omitempty"` // whose pointer
	Window  string   `json:"window,omitempty"`  // dsh-cua's window id
	X       *float64 `json:"x,omitempty"`       // in that window, points from its top-left
	Y       *float64 `json:"y,omitempty"`
	Gesture string   `json:"gesture,omitempty"` // move, click, drag (op)
	ToX     *float64 `json:"toX,omitempty"`     // drag end, in the window
	ToY     *float64 `json:"toY,omitempty"`
	Text    string   `json:"text,omitempty"` // bubble
	Icon    string   `json:"icon,omitempty"` // the bubble's icon: click, key, pen, look (pointerPageHTML)
}

const pointerMaxBody = 64 << 10

var (
	pointerServerOnce sync.Once
	pointerServerEnv  []string
	pointerUI         = &pointerOverlay{events: make(chan pointerEvent, 256)}
)

// pointerListenText is the pill's word for a turn done well while the quick
// box listens hands-free (user 12-21: 「做完了」 over and over while talking
// to it; the box itself says 「在听…」 then).
const pointerListenText = "在听"

// pointerListening tells whether the quick box listens hands-free now
// (quickPanel.talking; set once the box is up). Nil: never.
var pointerListening atomic.Pointer[func() bool]

// pointerEndWhileListening: a turn that ended well (done, no text, no icon:
// 「做完了」) while the quick box listens hands-free reads 「在听」 instead.
// Stopped, failed, a reply or a question in the pill (text) stay as they are;
// with listening over the pointer is as before.
func pointerEndWhileListening(e pointerEvent, listening bool) pointerEvent {
	if e.Kind != "done" || e.Text != "" || e.Icon != "" || !listening {
		return e
	}
	e.Text, e.Icon = pointerListenText, "listen"
	return e
}

func pointerListeningNow() bool {
	if f := pointerListening.Load(); f != nil && *f != nil {
		return (*f)()
	}
	return false
}

// pointerAgentEnv serves the endpoint (once per shell) and returns the
// variables that tell dsh-qiao-desktop where it is. Empty where computer use
// is off (desktopToolsOn) and where the shell cannot place a pointer.
func pointerAgentEnv() []string {
	if !desktopToolsOn || !pointerSupported {
		return nil
	}
	pointerServerOnce.Do(func() {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			log.Printf("pointer: listen: %v", err)
			return
		}
		buf := make([]byte, 24)
		if _, err := rand.Read(buf); err != nil {
			log.Printf("pointer: token: %v", err)
			_ = ln.Close()
			return
		}
		token := hex.EncodeToString(buf)
		srv := &http.Server{Handler: pointerHandler(token, pointerUI.push), ReadHeaderTimeout: 10 * time.Second}
		go func() {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("pointer: serve: %v", err)
			}
		}()
		go pointerUI.run()
		pointerServerEnv = []string{
			"QIAO_POINTER_API=http://" + ln.Addr().String() + "/pointer",
			"QIAO_POINTER_TOKEN=" + token,
		}
	})
	return pointerServerEnv
}

// pointerHandler takes POST /pointer with the token, one event or an array of
// them, and answers at once: drawing never holds the Agent up.
func pointerHandler(token string, push func(pointerEvent)) http.Handler {
	want := []byte("Bearer " + token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/pointer" {
			http.NotFound(w, r)
			return
		}
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), want) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, pointerMaxBody+1))
		if err != nil || len(body) > pointerMaxBody {
			http.Error(w, "body too large", http.StatusRequestEntityTooLarge)
			return
		}
		var events []pointerEvent
		trimmed := strings.TrimSpace(string(body))
		if strings.HasPrefix(trimmed, "[") {
			err = json.Unmarshal(body, &events)
		} else {
			var one pointerEvent
			err = json.Unmarshal(body, &one)
			events = []pointerEvent{one}
		}
		if err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		for _, e := range events {
			if e.Kind != "" {
				push(e)
			}
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

// pointerOverlay owns the panel. One goroutine (run) handles every event in
// order; the panel is made on the first event that has a place.
type pointerOverlay struct {
	events chan pointerEvent

	win      *application.WebviewWindow
	screen   pointerRect // the panel covers this screen (global points, top-left origin)
	shown    bool
	dirty    bool // screen changed: apply SetSize/SetPosition before the next frame
	lastGX   float64
	lastGY   float64
	havePos  bool
	session  string
	hideTime *time.Timer
	logged   int // events written to the log so far
}

// note logs what the overlay did with an event, every one of them, so each
// step of a run can be read from qiao.log (12-20: the first 40 were not
// enough for one task). Development builds only: release builds also show the
// pointer (desktopToolsOn) but do not fill qiao.log with every move.
func (o *pointerOverlay) note(format string, args ...any) {
	if !devToolsOn {
		return
	}
	o.logged++
	log.Printf("pointer #%d: "+format, append([]any{o.logged}, args...)...)
}

// pointerTextNote 是气泡文字在日志里的样子：只记事件类型和字数，不记原文。
// 气泡里有打的字、填的值、等出现的字、做完时回复的开头，无痕会话的也从这里过，
// 这边认不出是不是无痕会话，所以一律不记文字（12-20 复审：原来只遮「输入」「填」后面的字，字里带「」」还会提前结束）。
func pointerTextNote(kind, text string) string {
	return fmt.Sprintf("%s: %d 字", kind, utf8.RuneCountInString(text))
}

type pointerRect struct{ X, Y, W, H float64 }

func (r pointerRect) contains(x, y float64) bool {
	return x >= r.X && x < r.X+r.W && y >= r.Y && y < r.Y+r.H
}

// push queues an event; when the queue is full (the panel is behind) the
// oldest goes, since only the latest place matters.
func (o *pointerOverlay) push(e pointerEvent) {
	for {
		select {
		case o.events <- e:
			return
		default:
			select {
			case <-o.events:
			default:
			}
		}
	}
}

func (o *pointerOverlay) run() {
	for e := range o.events {
		o.handle(e)
	}
}

// pointerFrame is what the page draws (pointerPageJS's qp()).
type pointerFrame struct {
	Kind    string   `json:"kind"`
	X       *float64 `json:"x,omitempty"` // in the panel
	Y       *float64 `json:"y,omitempty"`
	ToX     *float64 `json:"toX,omitempty"`
	ToY     *float64 `json:"toY,omitempty"`
	Gesture string   `json:"gesture,omitempty"`
	Text    string   `json:"text,omitempty"`
	Icon    string   `json:"icon,omitempty"`
}

func (o *pointerOverlay) handle(e pointerEvent) {
	if e.Session != "" && o.session != "" && e.Session != o.session && e.Kind != "op" && e.Kind != "say" {
		return // another session's think/done does not move this pointer
	}
	e = pointerEndWhileListening(e, e.Kind == "done" && pointerListeningNow())
	switched := pointerTakesOver(o.session, e)
	if e.Session != "" && (e.Kind == "op" || e.Kind == "say") {
		o.session = e.Session
	}
	frame := pointerFrame{Kind: e.Kind, Gesture: e.Gesture, Text: e.Text, Icon: e.Icon}
	if e.Window != "" && e.X != nil && e.Y != nil {
		win, ok := pointerWindowRect(e.Window)
		if !ok {
			o.note("%s: window %s not found", e.Kind, e.Window)
		}
		if ok {
			gx, gy := win.X+*e.X, win.Y+*e.Y
			if !o.place(gx, gy) {
				o.note("%s: no screen has %.0f,%.0f (window %s at %.0f,%.0f)", e.Kind, gx, gy, e.Window, win.X, win.Y)
				return
			}
			o.applyScreen()
			// Show before reading the frame: macOS moves the panel out of the
			// menu bar and the Dock only once it is on screen (12-17: the first
			// place was taken at 0,0, the panel then sat at 79,30).
			o.stopHideTimer()
			if !o.shown {
				o.shown = true
				o.win.Show()
			}
			ox, oy := o.origin()
			x, y := gx-ox, gy-oy
			frame.X, frame.Y = &x, &y
			o.lastGX, o.lastGY, o.havePos = gx, gy, true
			o.note("%s %s: window %s at %.0f,%.0f → %.0f,%.0f in the panel at %.0f,%.0f", e.Kind, e.Gesture, e.Window, win.X, win.Y, x, y, ox, oy)
			if e.ToX != nil && e.ToY != nil {
				tx, ty := win.X+*e.ToX-ox, win.Y+*e.ToY-oy
				frame.ToX, frame.ToY = &tx, &ty
			}
		}
	}
	if o.win == nil {
		o.note("%s: no place yet, dropped (window %q)", e.Kind, e.Window)
		return // nothing has had a place yet: a bubble alone has nowhere to be
	}
	if switched {
		// Words the page still holds back (its pacing) were the last session's.
		o.win.ExecJS("window.qp&&window.qp({kind:'reset'})")
	}
	if frame.X == nil {
		o.note("%s", pointerTextNote(e.Kind, e.Text))
	}
	switch e.Kind {
	case "done":
		o.stopHideTimer()
		o.hideTime = time.AfterFunc(pointerDoneHold(e.Text), func() { o.push(pointerEvent{Kind: "hide"}) })
	case "hide":
		o.session = ""
		if o.shown {
			o.shown = false
			// Tell the page first: its thinking-word timer would keep running on the hidden panel.
			o.win.ExecJS("window.qp&&window.qp({kind:'hide'})")
			o.win.Hide()
		}
		return
	default:
		o.stopHideTimer()
		o.applyScreen()
		if !o.shown {
			o.shown = true
			o.win.Show()
		}
	}
	raw, err := json.Marshal(frame)
	if err != nil {
		return
	}
	o.win.ExecJS("window.qp&&window.qp(" + string(raw) + ")")
}

// pointerTakesOver: e moves the pointer from the session that had it to
// another (an op or a say from another session; think and done never do).
func pointerTakesOver(current string, e pointerEvent) bool {
	return e.Session != "" && current != "" && e.Session != current && (e.Kind == "op" || e.Kind == "say")
}

// pointerDoneHold is how long the panel stays after done: 2.5 s for 「做完了」;
// with the reply in the pill, as long as the page holds it (6 s at most, 2.2 s
// plus 90 ms a character) and a little more for the fade.
func pointerDoneHold(text string) time.Duration {
	if text == "" {
		return 2500 * time.Millisecond
	}
	d := 2600*time.Millisecond + time.Duration(utf8.RuneCountInString(text))*90*time.Millisecond
	if d > 6500*time.Millisecond {
		d = 6500 * time.Millisecond
	}
	return d
}

// origin is where the panel's top-left really is. macOS keeps a window out
// of the menu bar and the Dock, so a panel asked to sit at the screen's
// corner lands lower and to the right (12-17: at 79,30 on a 3440×1440 screen
// with the Dock on the left), and every place must be taken from its real
// frame, not from the screen's.
func (o *pointerOverlay) origin() (float64, float64) {
	if o.win != nil {
		if b := o.win.Bounds(); b.Width > 0 && b.Height > 0 {
			return float64(b.X), float64(b.Y)
		}
	}
	return o.screen.X, o.screen.Y
}

func (o *pointerOverlay) stopHideTimer() {
	if o.hideTime != nil {
		o.hideTime.Stop()
		o.hideTime = nil
	}
}

// place makes sure the panel covers the screen that has (gx, gy), making it
// on first use. False when no screen has the point.
func (o *pointerOverlay) place(gx, gy float64) bool {
	if o.win != nil && o.screen.contains(gx, gy) {
		return true
	}
	screen, ok := pointerScreenAt(gx, gy)
	if !ok {
		return false
	}
	o.screen = screen
	o.dirty = true
	if o.win == nil {
		app := application.Get()
		if app == nil {
			return false
		}
		o.win = app.Window.NewWithOptions(pointerWindowOptions(screen))
	}
	return true
}

// applyScreen moves the panel onto o.screen. Wails' SetPosition takes global
// points from the primary screen's top-left (the space CGWindowList reports
// windows in) and keeps the frame's size, so the size goes first.
func (o *pointerOverlay) applyScreen() {
	if !o.dirty || o.win == nil {
		return
	}
	o.dirty = false
	o.win.SetSize(int(o.screen.W), int(o.screen.H))
	o.win.SetPosition(int(o.screen.X), int(o.screen.Y))
	o.win.ExecJS("window.qp&&window.qp({kind:'jump'})")
}

func pointerWindowOptions(screen pointerRect) application.WebviewWindowOptions {
	return application.WebviewWindowOptions{
		Name:              "qiao-pointer",
		Title:             "Qiao pointer",
		Width:             int(screen.W),
		Height:            int(screen.H),
		Frameless:         true,
		DisableResize:     true,
		Hidden:            true,
		AlwaysOnTop:       true,
		IgnoreMouseEvents: true,
		BackgroundType:    application.BackgroundTypeTransparent,
		BackgroundColour:  application.NewRGBA(0, 0, 0, 0),
		HTML:              pointerPageHTML,
		Mac: application.MacWindow{
			Backdrop:      application.MacBackdropTransparent,
			DisableShadow: true,
			WindowClass:   application.MacWindowClassPanel,
			PanelPreferences: application.MacPanelPreferences{
				NonActivating: true,
				// Never key: keys the Agent types must reach the app it works in.
				BecomesKeyOnlyIfNeeded: true,
			},
			WindowLevel: application.MacWindowLevelStatus,
			CollectionBehavior: application.MacWindowCollectionBehaviorCanJoinAllSpaces |
				application.MacWindowCollectionBehaviorStationary |
				application.MacWindowCollectionBehaviorIgnoresCycle |
				application.MacWindowCollectionBehaviorFullScreenAuxiliary,
		},
	}
}
