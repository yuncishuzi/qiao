package app

// The calendar agent is the shell's half of Qiao's calendar plugin: the plugin
// runs inside dsh (no EventKit, no permission prompts), so the tools post one
// request to a loopback endpoint in this process, which owns the system
// calendar and the permission. Same shape as the browser agent, for the same
// reason: the secret stays in the shell, dsh only receives where to ask.

import (
	"context"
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
	"strings"
	"sync"
	"time"
)

// calendarCallTimeout bounds one tool call, including a first-run permission
// prompt the user is still reading.
const calendarCallTimeout = 2 * time.Minute

// calendarError is the failure shape the plugin maps to a sentence: the code
// names what happened, the message is what the model should say.
type calendarError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e calendarError) Error() string { return e.Message }

// calendarBackend is the platform half: EventKit on macOS, nil everywhere else
// (the plugin is then not given an endpoint, so its tools never register).
type calendarBackend interface {
	Handle(ctx context.Context, op string, args json.RawMessage) (any, error)
}

var calendarNative calendarBackend

// ── the switch ────────────────────────────────────────────────────────────

// calendarSettingsFile holds {"enabled":bool}. It lives beside the update
// state, not in a workspace: the calendar belongs to this Mac, not to a team.
func calendarSettingsFile() string {
	if p := strings.TrimSpace(os.Getenv("QIAO_CALENDAR_SETTINGS")); p != "" {
		return p
	}
	return filepath.Join(roamingDir(), "calendar.json")
}

// calendarEnabled reports whether the user switched the calendar on. Off until
// asked: the first system prompt must happen when the user opens the switch,
// not when a Bot first tries to write an event.
func calendarEnabled() bool {
	b, err := os.ReadFile(calendarSettingsFile())
	if err != nil {
		return false
	}
	var settings struct {
		Enabled bool `json:"enabled"`
	}
	if err := json.Unmarshal(b, &settings); err != nil {
		return false
	}
	return settings.Enabled
}

func setCalendarEnabled(enabled bool) error {
	path := calendarSettingsFile()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.Marshal(map[string]bool{"enabled": enabled})
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// ── loopback endpoint ─────────────────────────────────────────────────────

type calendarRequest struct {
	Op   string          `json:"op"`
	Args json.RawMessage `json:"args"`
}

type calendarReply struct {
	OK    bool           `json:"ok"`
	Value any            `json:"value,omitempty"`
	Error *calendarError `json:"error,omitempty"`
}

// calendarHandler answers one call from the plugin. The switch and the
// platform are answered here so the plugin can show its card without a
// permission prompt.
func calendarHandler(token string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply := func(status int, body calendarReply) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(body)
		}
		if r.Method != http.MethodPost || r.URL.Path != "/calendar" {
			reply(http.StatusNotFound, calendarReply{Error: &calendarError{Code: "not_found", Message: "not found"}})
			return
		}
		got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
			reply(http.StatusUnauthorized, calendarReply{Error: &calendarError{Code: "unauthorized", Message: "unauthorized"}})
			return
		}
		var req calendarRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
			reply(http.StatusBadRequest, calendarReply{Error: &calendarError{Code: "invalid_argument", Message: "参数不对。"}})
			return
		}
		switch req.Op {
		case "settings":
			// The card both reads and writes the switch over this endpoint, so it
			// must answer while the calendar is off: a switched-off shell would
			// otherwise have no way to be switched on again.
			if len(req.Args) > 0 {
				var args struct {
					Enabled *bool `json:"enabled"`
				}
				if err := json.Unmarshal(req.Args, &args); err != nil {
					reply(http.StatusOK, calendarReply{Error: &calendarError{Code: "invalid_argument", Message: "参数不对。"}})
					return
				}
				if args.Enabled != nil {
					if err := setCalendarEnabled(*args.Enabled); err != nil {
						reply(http.StatusOK, calendarReply{Error: &calendarError{Code: "calendar_failed", Message: err.Error()}})
						return
					}
				}
			}
			reply(http.StatusOK, calendarReply{OK: true, Value: map[string]any{
				"enabled":  calendarEnabled(),
				"platform": calendarPlatform(),
				// Tools are registered when dsh starts, so a flip takes effect at
				// the next launch.
				"restartRequired": true,
			}})
			return
		}
		if !calendarEnabled() {
			reply(http.StatusOK, calendarReply{Error: &calendarError{Code: "calendar_disabled", Message: "日历还没打开：请用户在扩展页里打开「日历」，然后重启 Qiao。"}})
			return
		}
		if calendarNative == nil {
			reply(http.StatusOK, calendarReply{Error: &calendarError{Code: "unsupported_platform", Message: "此功能目前只支持 macOS。"}})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), calendarCallTimeout)
		defer cancel()
		value, err := calendarNative.Handle(ctx, req.Op, req.Args)
		if err != nil {
			var known calendarError
			if errors.As(err, &known) {
				reply(http.StatusOK, calendarReply{Error: &known})
				return
			}
			reply(http.StatusOK, calendarReply{Error: &calendarError{Code: "calendar_failed", Message: err.Error()}})
			return
		}
		reply(http.StatusOK, calendarReply{OK: true, Value: value})
	})
}

// calendarPlatform names the half that answers, so the plugin can say why its
// tools are missing.
func calendarPlatform() string {
	if calendarNative == nil {
		return "none"
	}
	return "darwin"
}

var (
	calendarAgentOnce sync.Once
	calendarAgentVars []string
)

// calendarAgentEnv serves the endpoint once per shell and returns the variables
// that tell dsh-qiao-calendar where it is. The endpoint exists even while the
// calendar is off — the switch is operated through it — and QIAO_CALENDAR_ENABLED
// tells the plugin whether to register its tools at all.
func calendarAgentEnv() []string {
	if calendarNative == nil {
		return nil
	}
	calendarAgentOnce.Do(func() {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			log.Printf("calendar agent: listen: %v", err)
			return
		}
		buf := make([]byte, 24)
		if _, err := rand.Read(buf); err != nil {
			log.Printf("calendar agent: token: %v", err)
			_ = ln.Close()
			return
		}
		token := hex.EncodeToString(buf)
		srv := &http.Server{Handler: calendarHandler(token), ReadHeaderTimeout: 10 * time.Second}
		go func() {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("calendar agent: serve: %v", err)
			}
		}()
		enabled := "0"
		if calendarEnabled() {
			enabled = "1"
		}
		calendarAgentVars = []string{
			"QIAO_CALENDAR_API=http://" + ln.Addr().String() + "/calendar",
			"QIAO_CALENDAR_TOKEN=" + token,
			"QIAO_CALENDAR_ENABLED=" + enabled,
		}
	})
	return calendarAgentVars
}
