package app

// The shell's side of internal/browserhub: the agent's half of the Browser
// tabs (the loopback endpoint, the op policy, the phone's take-over) lives
// there, shared with the cloud computer's browser service
// (cmd/qiao-browserd). Here the shell plugs its native views in (macOS
// browser_darwin.go, Windows browser_windows*.go), its data directory, the
// system keychain for saved website passwords and the gateway's vision
// model, and serves the endpoint to dsh. The names below keep the shell's
// code as it was before the split.

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/zalando/go-keyring"

	"qiao/internal/browserhub"
)

// browserNative is the platform half. agent runs one op on a view and
// answers through browserAgents.Reply(req, json) — {"ok":true,"value":…} or
// {"ok":false,"error":"…"}; evalHost runs script in the harness page.
type browserNative interface {
	evalHost(win application.Window, js string)
	agent(win application.Window, view string, req int64, op, payload string)
	command(win application.Window, req browserRequest)
	profilesSupported() bool
	dropProfile(profile, fallback string)
}

// browserNativeImpl is nil where the shell has no native view (not macOS or
// Windows): no endpoint is served and the tools are not registered.
var browserNativeImpl browserNative

var browserAgents = newBrowserHub()

func newBrowserHub() *browserhub.Hub {
	h := browserhub.New(nil)
	// browserNativeImpl is set by the platform's init, after this runs.
	h.SetNativeFunc(func() browserhub.Native {
		if browserNativeImpl == nil {
			return nil
		}
		return hubNative{browserNativeImpl}
	})
	return h
}

// hubNative hands the hub's calls to the shell's native half.
type hubNative struct{ n browserNative }

func appWindow(win browserhub.Window) application.Window {
	w, _ := win.(application.Window)
	return w
}

func (a hubNative) EvalHost(win browserhub.Window, js string) { a.n.evalHost(appWindow(win), js) }
func (a hubNative) Agent(win browserhub.Window, view string, req int64, op, payload string) {
	a.n.agent(appWindow(win), view, req, op, payload)
}
func (a hubNative) Command(win browserhub.Window, req browserRequest) {
	a.n.command(appWindow(win), req)
}
func (a hubNative) ProfilesSupported() bool              { return a.n.profilesSupported() }
func (a hubNative) DropProfile(profile, fallback string) { a.n.dropProfile(profile, fallback) }

// siteKeyringService: app.qiao.community.sites, a test build's own (flavor.go).
var siteKeyringService = appBundleID() + ".sites"

func init() {
	browserhub.SetDataDir(roamingDir)
	browserhub.SetKeychain(
		func(id string) (string, error) { return keychainAnswer(keyring.Get(siteKeyringService, id)) },
		func(id, password string) error { return keyring.Set(siteKeyringService, id, password) },
		func(id string) error {
			_, err := keychainAnswer("", keyring.Delete(siteKeyringService, id))
			return err
		},
	)
	browserhub.SetVisionReader(visionReader)
}

// keychainAnswer says "not there" the hub's way.
func keychainAnswer(value string, err error) (string, error) {
	if errors.Is(err, keyring.ErrNotFound) {
		return value, browserhub.ErrKeyNotFound
	}
	return value, err
}

// browserProfileStore is the profile list, with the calls the native halves
// make.
var browserProfileStore = shellProfiles{browserhub.DefaultProfiles}

type shellProfiles struct{ p *browserhub.Profiles }

func (s shellProfiles) storeFor(id string) string                    { return s.p.StoreFor(id) }
func (s shellProfiles) snapshot() browserhub.ProfileList             { return s.p.Snapshot() }
func (s shellProfiles) nameOf(id string) string                      { return s.p.NameOf(id) }
func (s shellProfiles) setDefault(id string) error                   { return s.p.SetDefault(id) }
func (s shellProfiles) lookup(key string) (browserhub.Profile, bool) { return s.p.Lookup(key) }

func newUUID() string { return browserhub.NewUUID() }

// ── the names the shell's browser code uses ─────────────────────────────

type (
	browserRequest = browserhub.Request
	browserState   = browserhub.State
	winRand        = browserhub.Rand
	winPathPoint   = browserhub.PathPoint
	winKey         = browserhub.Key
	winTypeUnit    = browserhub.TypeUnit
	winMark        = browserhub.Mark
)

const (
	browserOpShow          = browserhub.OpShow
	browserOpHide          = browserhub.OpHide
	browserOpLoad          = browserhub.OpLoad
	browserOpBack          = browserhub.OpBack
	browserOpForward       = browserhub.OpForward
	browserOpReload        = browserhub.OpReload
	browserOpStop          = browserhub.OpStop
	browserOpFreeze        = browserhub.OpFreeze
	browserOpClip          = browserhub.OpClip
	browserOpCertAllow     = browserhub.OpCertAllow
	browserOpClose         = browserhub.OpClose
	browserOpReset         = browserhub.OpReset
	browserOpTakeOver      = browserhub.OpTakeOver
	browserOpHandBack      = browserhub.OpHandBack
	browserOpAgentOn       = browserhub.OpAgentOn
	browserOpAgentOff      = browserhub.OpAgentOff
	browserOpRemoteHold    = browserhub.OpRemoteHold
	browserOpRemoteSize    = browserhub.OpRemoteSize
	browserOpRemoteZoom    = browserhub.OpRemoteZoom
	browserOpBotSize       = browserhub.OpBotSize
	browserOpProfiles      = browserhub.OpProfiles
	browserOpProfileCreate = browserhub.OpProfileCreate
	browserOpProfileRename = browserhub.OpProfileRename
	browserOpProfileDelete = browserhub.OpProfileDelete
	browserOpProfileSwitch = browserhub.OpProfileSwitch
	browserOpBackground    = browserhub.OpBackground
	browserOpRekey         = browserhub.OpRekey
	browserOpBind          = browserhub.OpBind
	browserOpBindErr       = browserhub.OpBindErr
	browserOpShown         = browserhub.OpShown
	browserOpUnshown       = browserhub.OpUnshown

	winAgentWorld = browserhub.AgentWorld
)

var (
	browserIDPattern = browserhub.IDPattern
	errNoView        = browserhub.ErrNoView

	browserURLAllowed = browserhub.URLAllowed
	hostOf            = browserhub.HostOf

	winMousePath    = browserhub.MousePath
	winHoverStart   = browserhub.HoverStart
	winDragPath     = browserhub.DragPath
	winKeyFor       = browserhub.KeyFor
	winNamedKey     = browserhub.NamedKey
	winTypeUnits    = browserhub.TypeUnits
	winWheelSteps   = browserhub.WheelSteps
	winDrawMarks    = browserhub.DrawMarks
	winReplyOK      = browserhub.ReplyOK
	winReplyFail    = browserhub.ReplyFail
	cdpEvalParams   = browserhub.CDPEvalParams
	cdpMainFrame    = browserhub.CDPMainFrame
	cdpWorldParams  = browserhub.CDPWorldParams
	cdpWorldContext = browserhub.CDPWorldContext
	cdpContextGone  = browserhub.CDPContextGone
	cdpEvalReply    = browserhub.CDPEvalReply
	cdpAttached     = browserhub.CDPAttached
	cdpDetached     = browserhub.CDPDetached
	cdpTargetURL    = browserhub.CDPTargetURL
	cdpCrossFrames  = browserhub.CDPCrossFrames
	cdpFrameList    = browserhub.CDPFrameList
	cdpEvalFrame    = browserhub.CDPEvalFrame
)

// The frame targets and frame refs of browser_windows_frames.go.
type (
	cdpFrameTarget = browserhub.CDPFrameTarget
	frameRef       = browserhub.FrameRef
)

// cdpAutoAttachParams: attach a page's frame targets as flat sessions (browser_windows_frames.go).
const cdpAutoAttachParams = `{"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}`

// ── the loopback endpoint ───────────────────────────────────────────────

var (
	agentServerOnce sync.Once
	agentServerEnv  []string
)

// browserAgentEnv serves the endpoint (once per shell) and returns the
// variables that tell dsh-qiao-browser where it is. Empty where there is no
// native browser.
func browserAgentEnv() []string {
	if browserNativeImpl == nil {
		return nil
	}
	agentServerOnce.Do(func() {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			log.Printf("browser agent: listen: %v", err)
			return
		}
		buf := make([]byte, 24)
		if _, err := rand.Read(buf); err != nil {
			log.Printf("browser agent: token: %v", err)
			_ = ln.Close()
			return
		}
		token := hex.EncodeToString(buf)
		srv := &http.Server{Handler: browserAgents.Handler(token), ReadHeaderTimeout: 10 * time.Second}
		go func() {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("browser agent: serve: %v", err)
			}
		}()
		agentServerEnv = []string{
			"QIAO_BROWSER_API=http://" + ln.Addr().String() + "/browser",
			"QIAO_BROWSER_TOKEN=" + token,
		}
	})
	return agentServerEnv
}
