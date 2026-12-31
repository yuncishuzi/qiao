package browserhub

// The agent's side of the browser, shared by the desktop shells
// (internal/app: a WKWebView on macOS, WebView2 on Windows) and the cloud
// computer's browser service (cmd/qiao-browserd: a remote browser sandbox
// over the DevTools protocol): the loopback endpoint dsh-qiao-browser calls,
// the policy around each op (risk prompts, pacing, careful input, publish
// confirmation, the take-over guard, refs found again) and the phone's
// take-over (remote-*). The platform half comes in as a Native.
//
// This file names what the shells use; the rest keeps the names the code has
// always had inside the shell.

import (
	"errors"
	"net/http"
	"os"
	"time"
)

// Window is the harness window the hub hands back to its Native (an
// application.Window in the shells; anything non-nil on the cloud computer).
type Window = any

// Hub is the agent's side of the browser tabs.
type Hub = agentHub

// New makes a hub on native; nil native asks SetNativeFunc's function.
func New(native Native) *Hub { return newAgentHub(native) }

// SetNativeFunc gives the platform half when the hub was made without one:
// the shells set theirs in an init function, after the hub exists.
func (h *agentHub) SetNativeFunc(fn func() Native) { h.nativeFn = fn }

// SetCloud makes this the cloud computer's hub (cmd/qiao-browserd): no
// sidebar (every session works in a background page), confirmations asked
// even then, one profile, no saved passwords, and the user sent to the phone.
func (h *agentHub) SetCloud() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.cloud = true
	h.profiles = nil
}

// SetPace sets the pause before an action (careful: min–max; otherwise a
// third of it); tests set 0.
func (h *agentHub) SetPace(min, max time.Duration) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.paceMin, h.paceMax = min, max
}

// Handler serves the loopback endpoint (POST /browser, bearer token).
func (h *agentHub) Handler(token string) http.Handler { return h.handler(token) }

// Reply delivers a native answer to request req.
func (h *agentHub) Reply(req int64, payload string) { h.reply(req, payload) }

// The harness page's messages (internal/app browser.go).
func (h *agentHub) PageReset(win Window) { h.pageReset(win) }
func (h *agentHub) PageBind(win Window, req int64, session, view string, fresh bool) {
	h.pageBind(win, req, session, view, fresh)
}
func (h *agentHub) PageBindFailed(req int64, reason string) { h.pageBindFailed(req, reason) }
func (h *agentHub) PageShown(session, view string, on bool) { h.pageShown(session, view, on) }
func (h *agentHub) SetBotSize(w, ht, pref float64)          { h.setBotSize(w, ht, pref) }
func (h *agentHub) PageUnbind(view string)                  { h.pageUnbind(view) }
func (h *agentHub) HandedBack(win Window, view string)      { h.handedBack(win, view) }
func (h *agentHub) PageProfiles(win Window, req Request)    { h.pageProfiles(win, req) }
func (h *agentHub) PushProfiles(win Window, problem string) { h.pushProfiles(win, problem) }

// ViewFor is the view bound to session.
func (h *agentHub) ViewFor(session string) (string, error) { return h.viewFor(session) }

// SessionOf is the session view is bound to, "" if none.
func (h *agentHub) SessionOf(view string) string { return h.sessionOf(view) }

// Views lists the bound sessions and their views.
func (h *agentHub) Views() map[string]string {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make(map[string]string, len(h.views))
	for s, v := range h.views {
		out[s] = v
	}
	return out
}

// ── shared names ─────────────────────────────────────────────────────────

type (
	// Request is one command for the platform half (and, in the shells, one
	// message from a Browser tab).
	Request = browserRequest
	// State is a view's "state" answer.
	State = browserState
)

// The commands (Request.Op).
const (
	OpShow          = browserOpShow
	OpHide          = browserOpHide
	OpLoad          = browserOpLoad
	OpBack          = browserOpBack
	OpForward       = browserOpForward
	OpReload        = browserOpReload
	OpStop          = browserOpStop
	OpFreeze        = browserOpFreeze
	OpClip          = browserOpClip
	OpCertAllow     = browserOpCertAllow
	OpClose         = browserOpClose
	OpReset         = browserOpReset
	OpTakeOver      = browserOpTakeOver
	OpHandBack      = browserOpHandBack
	OpAgentOn       = browserOpAgentOn
	OpAgentOff      = browserOpAgentOff
	OpRemoteHold    = browserOpRemoteHold
	OpRemoteSize    = browserOpRemoteSize
	OpRemoteZoom    = browserOpRemoteZoom
	OpBotSize       = browserOpBotSize
	OpProfiles      = browserOpProfiles
	OpProfileCreate = browserOpProfileCreate
	OpProfileRename = browserOpProfileRename
	OpProfileDelete = browserOpProfileDelete
	OpProfileSwitch = browserOpProfileSwitch
	OpBackground    = browserOpBackground
	OpRekey         = browserOpRekey
	OpBind          = browserOpBind
	OpBindErr       = browserOpBindErr
	OpShown         = browserOpShown
	OpUnshown       = browserOpUnshown
)

// BackgroundPrefix names pages made for sessions nobody is looking at.
const BackgroundPrefix = backgroundPrefix

var (
	// IDPattern is what view and session ids look like.
	IDPattern = browserIDPattern
	// ErrNoView: the view is gone.
	ErrNoView = errNoView
	// ErrNoVisionModel: the gateway has no model that reads pictures.
	ErrNoVisionModel = errNoVisionModel
)

// URLAllowed keeps the tabs to web pages (http and https).
func URLAllowed(raw string) bool { return browserURLAllowed(raw) }

// HostOf is a page URL's host, lower case.
func HostOf(pageURL string) string { return hostOf(pageURL) }

// SafeName keeps the letters, digits, - and _ of s, at most 64.
func SafeName(s string) string { return safeName(s) }

// AgentJS is browser_agent.js, the half of the agent that runs in the page.
func AgentJS() string { return browserAgentJS }

// ── where the hub keeps its files ───────────────────────────────────────

// dataDir holds the hub's files (profiles, saved passwords' list, the Bot
// popover's size): the shells' <dshGoDir>, set with SetDataDir.
var dataDir = os.TempDir

// SetDataDir sets where the hub keeps its files.
func SetDataDir(fn func() string) { dataDir = fn }

// ── profiles ─────────────────────────────────────────────────────────────

type (
	Profiles    = browserProfiles
	Profile     = browserProfile
	ProfileList = browserProfileList
)

// DefaultProfiles is the shells' profile list (<dataDir>/browser-profiles.json).
var DefaultProfiles = browserProfileStore

// NewProfiles is a profile list kept at path (tests).
func NewProfiles(path string) *Profiles { return &browserProfiles{path: path} }

// Profiles is the hub's profile list (nil on the cloud computer).
func (h *agentHub) Profiles() *Profiles { return h.profiles }

// SetProfiles replaces the hub's profile list (tests).
func (h *agentHub) SetProfiles(p *Profiles) { h.profiles = p }

// NewUUID is a random version-4 UUID.
func NewUUID() string { return newUUID() }

func (p *browserProfiles) StoreFor(id string) string         { return p.storeFor(id) }
func (p *browserProfiles) Snapshot() browserProfileList      { return p.snapshot() }
func (p *browserProfiles) NameOf(id string) string           { return p.nameOf(id) }
func (p *browserProfiles) SetDefault(id string) error        { return p.setDefault(id) }
func (p *browserProfiles) Lookup(key string) (Profile, bool) { return p.lookup(key) }

// ── reading the screen with a vision model ───────────────────────────────

// VisionClient reads a screenshot with a gateway model.
type VisionClient = visionClient

// NewVisionClient is a client of the gateway at base with token.
func NewVisionClient(base, token string, client *http.Client) VisionClient {
	return visionClient{base: base, token: token, http: client}
}

var errNoVisionReader = errors.New("这里用不了识图模型")

// visionReader is how the hub reads the screen with a model: the shells set
// the signed-in session's gateway and models (SetVisionReader).
var visionReader = func() (visionClient, string, error) { return visionClient{}, "", errNoVisionReader }

// SetVisionReader sets how the hub finds a vision model.
func SetVisionReader(fn func() (VisionClient, string, error)) { visionReader = fn }

// ── the DevTools protocol pieces (cdp.go, input.go) ─────────────────────

type (
	Rand      = winRand
	PathPoint = winPathPoint
	Key       = winKey
	TypeUnit  = winTypeUnit
	Mark      = winMark
)

const AgentWorld = winAgentWorld

var (
	MousePath       = winMousePath
	HoverStart      = winHoverStart
	DragPath        = winDragPath
	KeyFor          = winKeyFor
	NamedKey        = winNamedKey
	TypeUnits       = winTypeUnits
	WheelSteps      = winWheelSteps
	DrawMarks       = winDrawMarks
	ReplyOK         = winReplyOK
	ReplyFail       = winReplyFail
	CDPEvalParams   = cdpEvalParams
	CDPMainFrame    = cdpMainFrame
	CDPWorldParams  = cdpWorldParams
	CDPWorldContext = cdpWorldContext
	CDPContextGone  = cdpContextGone
	CDPEvalReply    = cdpEvalReply
	CDPAttached     = cdpAttached
	CDPDetached     = cdpDetached
	CDPTargetURL    = cdpTargetURL
	CDPCrossFrames  = cdpCrossFrames
	CDPFrameList    = cdpFrameList
	CDPEvalFrame    = cdpEvalFrameArgs
	DragStepsFor    = dragSteps
	NativeKeys      = nativeKeys
)

// CDPFrameTarget is an attached cross-origin frame target (cdp.go); FrameRef a
// frame the shell lists for op frames.
type (
	CDPFrameTarget = cdpFrameTarget
	FrameRef       = frameRef
)
