package browserhub

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	mrand "math/rand"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// The agent's side of the Browser tabs. dsh-qiao-browser's node half
// registers the browser_* tools; each call POSTs {session, op, args} to a
// loopback endpoint the shell serves (QIAO_BROWSER_API, with the bearer
// QIAO_BROWSER_TOKEN). The shell asks the harness page to open or reveal the
// session's agent tab in the right sidebar (window.__qiaoBrowserAgentOpen),
// the page binds the tab's view to the session ("bind"), and every later op
// runs on that native view: browser_agent.js inside the page for reading and
// script actions, native mouse and key events for clicks and keys. The close
// op takes the tab out of the sidebar (window.__qiaoBrowserAgentClose) and
// destroys the view.

//go:embed browser_agent.js
var browserAgentJS string

// Native is the platform half: the macOS and Windows shells
// (internal/app) and the cloud computer's browser service (cmd/qiao-browserd).
// Agent runs one op on a view and answers through the hub's Reply(req, json)
// — {"ok":true,"value":…} or {"ok":false,"error":"…"}; EvalHost runs script
// in the harness page (none on the cloud computer).
type Native interface {
	EvalHost(win Window, js string)
	Agent(win Window, view string, req int64, op, payload string)
	Command(win Window, req browserRequest)
	ProfilesSupported() bool
	DropProfile(profile, fallback string)
}

// browserNative is Native under the name the hub's code has always used.
type browserNative = Native

const (
	agentBindTimeout  = 8 * time.Second
	agentReplyTimeout = 75 * time.Second // above waitText's 60 s cap
	agentLoadTimeout  = 20 * time.Second
	agentCallTimeout  = 3 * time.Minute
	agentMaxRunSteps  = 30
	// The overlay stays this long after the agent's last op: long enough to
	// cover the model thinking between steps, short enough to free the tab.
	agentIdleAfter = 20 * time.Second
	// 同一个 Bot 的另一个会话在用它的浏览器时，最多等这么久（远低于 tools.js 的 190 秒）。
	agentHoldWait = 90 * time.Second
)

type agentBind struct {
	view  string
	fresh bool
	err   string
}

type agentHub struct {
	mu     sync.Mutex
	native browserNative
	win    Window
	// 页面键 → view (tab id)。页面键是 Agent 会话的 id；Bot 的会话（私聊的每一段、
	// 群里的座位）给的是 "bot:<botId>"（tools.js 的 key），同一个 Bot 共用一个页面。
	views map[string]string
	// shown: session → the tab its sidebar shows now (the page reports it),
	// bound or not. Only a device watching that session from afar (§27,
	// remote ops) falls back to it; the agent's own tools keep to views.
	shown   map[string]string
	replies map[int64]chan string
	binds   map[int64]chan agentBind
	next    int64
	tmpDir  string

	idleAfter time.Duration
	idle      map[string]*time.Timer // view → turns its overlay off

	// Sites whose page showed a risk-control prompt at the last observe:
	// actions there wait until the user has dealt with it.
	risks map[string]map[string]string
	// Sites that showed one at all this session: careful from then on.
	wary map[string]map[string]bool
	// Captchas the agent tries itself (session → host): failed tries, and
	// whether it acted since the last observe (riskTry / noteRisk).
	riskTries map[string]map[string]int
	riskActed map[string]map[string]bool
	// Views whose last observe had a password field or a publish-like button.
	sensitive map[string]bool

	paceMin, paceMax time.Duration // pause before a careful step (a third of it otherwise)

	profiles *browserProfiles

	refs map[string]map[string]refDesc // view → ref → what observe saw of it

	visionSeen map[string]visionSeen // view → the last screen a vision model read

	// Views whose agent had an action refused because the user had taken
	// the tab over: handing it back tells that agent (handedBack). 值是被拒的
	// 那个会话（Bot 共用页面时不一定是页面键本身）。
	awaiting map[string]string
	// holders: 页面键 → 现在用着它的会话（hold）。Bot 的私聊和群里座位共用一个页面，
	// 同一时刻只让一个会话操作；holdWait 0 是 agentHoldWait。
	holders  map[string]*pageHolder
	holdWait time.Duration
	// botW/botH: the Bot popover's page size (setBotSize), 0 until reported;
	// botPref the popover width the user set. Kept in sizeFile ("" is
	// <dshGoDir>/browser-bot-size.json), read once (sizeLoaded).
	botW, botH, botPref float64
	sizeFile            string
	sizeLoaded          bool
	// remoteSized: tabs a paired device set to its own page size while it
	// holds them (browser_remote.go); remoteSizeIdle 0 is remoteSizeIdle.
	remoteSized    map[string]*remoteSizeLease
	remoteSizeIdle time.Duration
	// remoteHeld: tabs a paired device holds, until it goes quiet for
	// remoteHoldIdle (0 is remoteHoldIdle) and the hold ends (remote.go).
	remoteHeld     map[string]*remoteSizeLease
	remoteHoldIdle time.Duration

	// creds: where saved website passwords are listed (nil is the shell's
	// one, siteCredentials); pending: a password the user typed into a card
	// without saving it, per Session (browser_credentials.go).
	creds   *credentialStore
	pending map[string]pendingCredential

	// nativeFn finds the platform half when native is nil (the shells set
	// theirs at init, after the hub is made).
	nativeFn func() Native
	// cloud: the hub of the cloud computer's browser service
	// (cmd/qiao-browserd, SetCloud): no sidebar or harness page, every page a
	// background page that someone may still be watching from a phone, one
	// profile, no saved passwords; the texts send the user to the phone.
	cloud bool
}

func newAgentHub(native browserNative) *agentHub {
	return &agentHub{
		native:  native,
		views:   map[string]string{},
		replies: map[int64]chan string{},
		binds:   map[int64]chan agentBind{},
		tmpDir:  filepath.Join(os.TempDir(), "qiao-browser"),

		idleAfter: agentIdleAfter,
		idle:      map[string]*time.Timer{},

		risks:     map[string]map[string]string{},
		wary:      map[string]map[string]bool{},
		sensitive: map[string]bool{},
		paceMin:   600 * time.Millisecond,
		paceMax:   2 * time.Second,

		profiles: browserProfileStore,
	}
}

func (h *agentHub) nativeImpl() browserNative {
	if h.native != nil {
		return h.native
	}
	if h.nativeFn != nil {
		return h.nativeFn()
	}
	return nil
}

// pageReset is a fresh harness page: its views are gone, and it is the page
// later agent calls go to.
func (h *agentHub) pageReset(win Window) {
	h.mu.Lock()
	h.win = win
	h.views = map[string]string{}
	h.shown = map[string]string{}
	h.mu.Unlock()
	h.pushBotSize(win)
}

// pageBind records that the page bound view (a Browser tab) to session,
// answering the open request req if one is waiting. A tab restored after a
// reload binds with no waiting request.
func (h *agentHub) pageBind(win Window, req int64, session, view string, fresh bool) {
	h.mu.Lock()
	if h.win == nil {
		h.win = win
	}
	old := h.views[session]
	adopt := strings.HasPrefix(old, backgroundPrefix) && old != view
	if adopt {
		// The session's background page goes to its new tab: same page,
		// same refs; the tab did not load it, so it is not fresh.
		if refs, ok := h.refs[old]; ok {
			h.refs[view] = refs
			delete(h.refs, old)
		}
		fresh = false
	}
	h.views[session] = view
	ch := h.binds[req]
	h.mu.Unlock()
	if adopt {
		if native := h.nativeImpl(); native != nil {
			native.Command(win, browserRequest{Op: browserOpRekey, ID: old, Name: view})
		}
	}
	if ch != nil {
		select {
		case ch <- agentBind{view: view, fresh: fresh}:
		default:
		}
	}
}

// backgroundPrefix names pages made for sessions nobody is looking at.
const backgroundPrefix = "bg-"

// background gives the session a page with no tab: the session's existing
// one if it has any (its tab is just off screen), else a new page in the
// parking window, where it stays visible to the site.
func (h *agentHub) background(session, url, profile string) (string, bool, error) {
	h.mu.Lock()
	view, ok := h.views[session]
	h.mu.Unlock()
	if ok {
		return view, false, nil
	}
	native := h.nativeImpl()
	win := h.window()
	if native == nil || win == nil {
		return "", false, errNoPage
	}
	view = backgroundPrefix + safeName(session)
	w, ht := h.botSize()
	native.Command(win, browserRequest{Op: browserOpBackground, ID: view, URL: url, Profile: profile, W: w, H: ht})
	h.mu.Lock()
	h.views[session] = view
	h.mu.Unlock()
	return view, true, nil
}

// Background pages open at the Bot column's page size (§27): the column's
// width, 16:9, as the harness page reports it (botsize), so a page looks the
// same whether the user opens the column on it or watches it from a phone.
const (
	defaultBotW = 704.0
	defaultBotH = 396.0
)

// The size is kept in a file (the page's localStorage starts empty every
// run, as its address changes), and handed to each fresh page so the popover
// opens as wide as the user left it.
type botSizeFile struct {
	W    float64 `json:"w"`
	H    float64 `json:"h"`
	Pref float64 `json:"pref,omitempty"`
}

func (h *agentHub) botSizePath() string {
	if h.sizeFile != "" {
		return h.sizeFile
	}
	return filepath.Join(dataDir(), "browser-bot-size.json")
}

// loadBotSize reads the kept size once; h.mu held.
func (h *agentHub) loadBotSize() {
	if h.sizeLoaded {
		return
	}
	h.sizeLoaded = true
	raw, err := os.ReadFile(h.botSizePath())
	if err != nil {
		return
	}
	var f botSizeFile
	if json.Unmarshal(raw, &f) == nil && f.W >= 240 && f.H >= 135 {
		h.botW, h.botH, h.botPref = f.W, f.H, f.Pref
	}
}

func (h *agentHub) setBotSize(w, ht, pref float64) {
	h.mu.Lock()
	h.loadBotSize()
	h.botW, h.botH = w, ht
	if pref > 0 {
		h.botPref = pref
	}
	f := botSizeFile{W: h.botW, H: h.botH, Pref: h.botPref}
	path := h.botSizePath()
	h.mu.Unlock()
	if b, err := json.Marshal(f); err == nil {
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
		tmp := path + ".tmp"
		if os.WriteFile(tmp, b, 0o644) == nil {
			_ = os.Rename(tmp, path)
		}
	}
}

func (h *agentHub) botSize() (float64, float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.loadBotSize()
	if h.botW <= 0 || h.botH <= 0 {
		return defaultBotW, defaultBotH
	}
	return h.botW, h.botH
}

// pushBotSize tells a fresh page the popover width the user left
// (window.__qiaoBrowserBotSize({pref})); nothing when none is kept.
func (h *agentHub) pushBotSize(win Window) {
	h.mu.Lock()
	h.loadBotSize()
	pref := h.botPref
	h.mu.Unlock()
	native := h.nativeImpl()
	if pref <= 0 || native == nil || win == nil {
		return
	}
	b, _ := json.Marshal(map[string]float64{"pref": pref})
	native.EvalHost(win, "window.__qiaoBrowserBotSize&&window.__qiaoBrowserBotSize("+string(b)+")")
}

func (h *agentHub) pageBindFailed(req int64, reason string) {
	h.mu.Lock()
	ch := h.binds[req]
	h.mu.Unlock()
	if ch != nil {
		select {
		case ch <- agentBind{err: reason}:
		default:
		}
	}
}

// pageUnbind forgets a closed tab: the session bound to it, the timer that
// would turn its overlay off, and the refs read from it.
func (h *agentHub) pageUnbind(view string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s, v := range h.views {
		if v == view {
			delete(h.views, s)
		}
	}
	for s, v := range h.shown {
		if v == view {
			delete(h.shown, s)
		}
	}
	if t := h.idle[view]; t != nil {
		t.Stop()
		delete(h.idle, view)
	}
	delete(h.refs, view)
	delete(h.awaiting, view)
	delete(h.sensitive, view)
}

// closeTab closes the session's browser tab (browser_tab_close). The page
// takes the tab out of the sidebar, so the user sees it go; a page nobody is
// looking at has no tab, so the view is destroyed here either way. Closing
// twice (the page's own close does it as well) only removes what is there.
func (h *agentHub) closeTab(session string) (any, error) {
	view, err := h.viewFor(session)
	if err != nil {
		return nil, err
	}
	if native := h.nativeImpl(); native != nil {
		if win := h.window(); win != nil {
			arg, _ := json.Marshal(map[string]any{"session": session, "view": view})
			native.EvalHost(win, "window.__qiaoBrowserAgentClose&&window.__qiaoBrowserAgentClose("+string(arg)+")")
		}
		h.pageUnbind(view)
		native.Command(h.window(), browserRequest{Op: browserOpClose, ID: view})
	} else {
		h.pageUnbind(view)
	}
	return map[string]any{"closed": true}, nil
}

// reply delivers a native answer.
func (h *agentHub) reply(req int64, payload string) {
	h.mu.Lock()
	ch := h.replies[req]
	h.mu.Unlock()
	if ch != nil {
		select {
		case ch <- payload:
		default:
		}
	}
}

func (h *agentHub) newReq() int64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.next++
	return h.next
}

func (h *agentHub) window() Window {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.win
}

var errNoPage = errors.New("Qiao 的页面还没准备好，稍后再试")

// ensure opens (or reveals) the session's agent tab and returns its view.
// fresh is true when the tab was just made and loads url by itself.
func (h *agentHub) ensure(ctx context.Context, session, url, profile string) (string, bool, error) {
	if h.cloud {
		// No sidebar to open a tab in: every session works in a page of its own.
		return h.background(session, url, profile)
	}
	win := h.window()
	native := h.nativeImpl()
	if win == nil || native == nil {
		return "", false, errNoPage
	}
	req := h.newReq()
	ch := make(chan agentBind, 1)
	h.mu.Lock()
	h.binds[req] = ch
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.binds, req)
		h.mu.Unlock()
	}()
	arg, _ := json.Marshal(map[string]any{"req": req, "session": session, "url": url, "profile": profile})
	native.EvalHost(win, "window.__qiaoBrowserAgentOpen&&window.__qiaoBrowserAgentOpen("+string(arg)+")")
	timer := time.NewTimer(agentBindTimeout)
	defer timer.Stop()
	select {
	case b := <-ch:
		if b.err == "other-session" || b.err == "not-ready" || b.err == "no-session" {
			// Nobody is looking at this session (a scheduled run, or the user
			// is in another one): work in a background page instead.
			return h.background(session, url, profile)
		}
		if b.err != "" {
			return "", false, bindError(b.err)
		}
		return b.view, b.fresh, nil
	case <-timer.C:
		return "", false, bindError("timeout")
	case <-ctx.Done():
		return "", false, ctx.Err()
	}
}

func bindError(reason string) error {
	switch reason {
	case "other-session":
		return errors.New("用户现在正看着别的会话，右侧栏打不开这个会话的浏览器：请用户切回这个会话（Bot 模式里是点开这个 Bot 的聊天）再试")
	case "closed":
		return errors.New("用户刚把这个浏览器关了：先别用浏览器，问问用户还要不要打开")
	case "not-ready", "no-session":
		return errors.New("这个会话的右侧栏还没准备好（Qiao 刚启动、会话还没显示）：请用户点开这个会话（Bot 模式里是这个 Bot 的聊天）后再试")
	default:
		return errors.New("右侧栏浏览器没有响应：请用户确认 Qiao 正显示这个会话，然后再试")
	}
}

// nativeCall runs one op on view and decodes the answer's value.
func (h *agentHub) nativeCall(ctx context.Context, view, op, payload string) (json.RawMessage, error) {
	win := h.window()
	native := h.nativeImpl()
	if win == nil || native == nil {
		return nil, errNoPage
	}
	req := h.newReq()
	ch := make(chan string, 1)
	h.mu.Lock()
	h.replies[req] = ch
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.replies, req)
		h.mu.Unlock()
	}()
	native.Agent(win, view, req, op, payload)
	timer := time.NewTimer(agentReplyTimeout)
	defer timer.Stop()
	select {
	case raw := <-ch:
		var out struct {
			OK    bool            `json:"ok"`
			Value json.RawMessage `json:"value"`
			Error string          `json:"error"`
		}
		if err := json.Unmarshal([]byte(raw), &out); err != nil {
			return nil, fmt.Errorf("浏览器回了看不懂的结果: %v", err)
		}
		if !out.OK {
			if out.Error == "no-view" {
				return nil, errNoView
			}
			return nil, errors.New(out.Error)
		}
		return out.Value, nil
	case <-timer.C:
		return nil, errors.New("页面没有在 75 秒内响应（可能卡住了）；可以 reload 后再试")
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

var errNoView = errors.New("浏览器标签已经关掉了：用 browser_tab_open 重新打开")

// errTakenOverCloud is errTakenOver on the cloud computer: the user holds
// the browser from a phone.
var errTakenOverCloud = errors.New("用户在手机上接管了这个浏览器，正在自己操作。先别再点击或输入：在对话里说明你在等，等用户交还后再继续（读页面不受影响）")

func (h *agentHub) takenOverError() error {
	if h.cloud {
		return errTakenOverCloud
	}
	return errTakenOver
}

var errTakenOver = errors.New("用户接管了这个浏览器标签，正在自己操作。先别再点击或输入：在对话里说明你在等，等用户点标签上的「交还给 Agent」后再继续（读页面不受影响）")

// touch marks the agent at work on view (the tab glows, the pointer shows).
func (h *agentHub) touch(view string) {
	h.mu.Lock()
	if t := h.idle[view]; t != nil {
		t.Stop()
		delete(h.idle, view)
	}
	h.mu.Unlock()
	if native := h.nativeImpl(); native != nil {
		native.Command(h.window(), browserRequest{Op: browserOpAgentOn, ID: view})
	}
}

// rest marks it quiet once nothing happened for idleAfter.
func (h *agentHub) rest(view string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if t := h.idle[view]; t != nil {
		t.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(h.idleAfter, func() {
		h.mu.Lock()
		current := h.idle[view] == timer
		if current {
			delete(h.idle, view)
		}
		h.mu.Unlock()
		if native := h.nativeImpl(); current && native != nil {
			native.Command(h.window(), browserRequest{Op: browserOpAgentOff, ID: view})
		}
	})
	h.idle[view] = timer
}

// actionOps change the page; they wait while the user has taken the tab over.
var actionOps = map[string]bool{
	"click": true, "fill": true, "select": true, "press": true, "scroll": true, "type": true, "upload": true,
	"back": true, "forward": true, "reload": true, "drag": true, "login": true, "hover": true,
}

// guard refuses an action while the user has the tab.
func (h *agentHub) guard(ctx context.Context, view string) (browserState, error) {
	s, err := h.state(ctx, view)
	if err != nil {
		return s, err
	}
	if s.TakenOver {
		who := holderOf(ctx)
		if who == "" {
			who = h.sessionOf(view)
		}
		h.mu.Lock()
		if h.awaiting == nil {
			h.awaiting = map[string]string{}
		}
		h.awaiting[view] = who
		h.mu.Unlock()
		return s, h.takenOverError()
	}
	return s, nil
}

// handedBack: the user handed view back. When its agent had stopped for it
// (an action refused while taken over), the page hears so
// (window.__qiaoBrowserResume({session})); in Bot mode dsh-qiao-bot then
// sends that Bot a hidden note (qiao-bot's browser-handed-back) so it carries
// on without the user having to say so. session 是被拒的那个会话（Bot 共用页面时
// 是它的私聊或群里座位，不是页面键）。
func (h *agentHub) handedBack(win Window, view string) {
	h.mu.Lock()
	session := h.awaiting[view]
	delete(h.awaiting, view)
	h.mu.Unlock()
	native := h.nativeImpl()
	if session == "" || native == nil || win == nil {
		return
	}
	b, _ := json.Marshal(map[string]string{"session": session, "view": view})
	native.EvalHost(win, "window.__qiaoBrowserResume&&window.__qiaoBrowserResume("+string(b)+")")
}

// riskHandoff tells the agent how the user takes over a login, a captcha or
// a payment: a Bot hands the browser over with browser_tab_handoff (a card
// in its chat, qiao-bot's qiao/browser-handoff.js), anyone else asks in words.
const riskHandoff = "要填账号密码或短信验证码时，有 browser_tab_credential 工具就用它请用户在卡片里填（Qiao 替你填进页面）；扫码、滑块、付款这类，有 browser_tab_handoff 工具就调用它把浏览器交给用户（reason 写 login / captcha / payment，site 写网站，note 用用户的语言写要做什么），然后结束这一轮，用户处理完你会收到回答；没有这个工具就请用户在侧栏浏览器里点「接管」处理（登录、滑块、验证码），处理完交还"

// cloudRiskHandoff is riskHandoff on the cloud computer: no password card,
// no sidebar, and the user watches the browser on the very phone a QR code
// would have to be scanned with.
const cloudRiskHandoff = "登录、滑块、验证码、付款这类，用 browser_tab_handoff 把浏览器交给用户（reason 写 login / captcha / payment，site 写网站，note 用用户的语言写要做什么），然后结束这一轮，用户在手机上处理完你会收到回答；没有这个工具就在回复里请用户在手机上打开你的浏览器接管处理，处理完交还。云电脑上扫码登录用不了（用户就是在这部手机上看浏览器，没法用它扫屏幕上的码）：要登录就先在页面上切到短信验证码登录或账号密码登录，再交给用户"

// handoffText is how the user takes over, for this hub.
func (h *agentHub) handoffText() string {
	if h.cloud {
		return cloudRiskHandoff
	}
	return riskHandoff
}

func (h *agentHub) riskError(phrase string) error {
	return fmt.Errorf("页面上有风控提示「%s」：先停下，%s；处理完 browser_tab_observe 确认提示没了再继续；没人在场（定时任务）就停下，在回复里写清楚卡在哪一步、要用户做什么", phrase, h.handoffText())
}

// eval runs one browser_agent.js op inside the page.
func (h *agentHub) eval(ctx context.Context, view, op string, args any) (json.RawMessage, error) {
	raw, err := h.evalOnce(ctx, view, op, args)
	if err == nil || !isRefLost(err) {
		return raw, cleanAgentError(err)
	}
	// The page lost the ref (a new content world, or the framework re-rendered
	// the element): find it again by what observe saw, then try once more.
	ref := refArg(args)
	desc, ok := h.refDescriptor(view, ref)
	if !ok {
		return nil, cleanAgentError(err)
	}
	found, rerr := h.evalOnce(ctx, view, "relocate", map[string]any{"ref": ref, "role": desc.Role, "name": desc.Name, "path": desc.Path})
	var res struct {
		OK bool `json:"ok"`
	}
	if rerr != nil || json.Unmarshal(found, &res) != nil || !res.OK {
		return nil, cleanAgentError(err)
	}
	raw, err = h.evalOnce(ctx, view, op, args)
	return raw, cleanAgentError(err)
}

func (h *agentHub) evalOnce(ctx context.Context, view, op string, args any) (json.RawMessage, error) {
	opJSON, _ := json.Marshal(op)
	argJSON, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	body := browserAgentJS + "\nreturn await __qiaoAgent(" + string(opJSON) + ", " + string(argJSON) + ");"
	return h.nativeCall(ctx, view, "eval", body)
}

// refDesc is what observe saw of a ref, to find its element again.
type refDesc struct {
	Role string  `json:"role"`
	Name string  `json:"name"`
	Path *string `json:"path"`
}

func isRefLost(err error) bool {
	return err != nil && (strings.Contains(err.Error(), "[ref-missing]") || strings.Contains(err.Error(), "[ref-gone]"))
}

// cleanAgentError drops the page's internal markers and the "Error: "
// prefixes WebKit adds, so the agent reads only the sentence.
func cleanAgentError(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	for _, m := range []string{"[ref-missing]", "[ref-gone]"} {
		msg = strings.ReplaceAll(msg, m, "")
	}
	for strings.HasPrefix(msg, "Error: ") {
		msg = strings.TrimPrefix(msg, "Error: ")
	}
	if msg == err.Error() {
		return err
	}
	return errors.New(msg)
}

func refArg(args any) string {
	if m, ok := args.(map[string]any); ok {
		if ref, ok := m["ref"].(string); ok {
			return strings.TrimPrefix(ref, "@")
		}
	}
	return ""
}

func (h *agentHub) rememberRefs(view string, refs map[string]refDesc) {
	if len(refs) == 0 {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.refs == nil {
		h.refs = map[string]map[string]refDesc{}
	}
	known := h.refs[view]
	if known == nil || len(known) > 5000 {
		known = map[string]refDesc{}
		h.refs[view] = known
	}
	for ref, d := range refs {
		known[ref] = d
	}
}

func (h *agentHub) refDescriptor(view, ref string) (refDesc, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d, ok := h.refs[view][ref]
	return d, ok && ref != ""
}

type browserState struct {
	URL          string `json:"url"`
	Title        string `json:"title"`
	Loading      bool   `json:"loading"`
	CanGoBack    bool   `json:"canGoBack"`
	CanGoForward bool   `json:"canGoForward"`
	Visible      bool   `json:"visible"`
	TakenOver    bool   `json:"takenOver"`
	// Remote: the paired device holding the take-over from afar (§27), by
	// name; "" when nobody or the user at this computer has it.
	Remote  string `json:"remote"`
	Profile string `json:"profile"`
	// PendingFiles: files set up by upload that no file chooser has taken
	// yet. ClosedChoosers counts file choosers the page opened during the
	// agent's work with nothing set up, which the shell closed.
	PendingFiles   int `json:"pendingFiles"`
	ClosedChoosers int `json:"closedChoosers"`
	// Chooser: a file chooser the page opened while a paired device holds
	// the tab (§27), waiting for the device to pick files on this computer
	// (remote op files); nil when none waits.
	Chooser *browserChooser `json:"chooser,omitempty"`
	// LoadError: the last navigation failed (nil once a new one starts).
	// Cert marks a server certificate the page could still be opened past
	// (certallow), URL the address that failed.
	LoadError *browserLoadError `json:"loadError,omitempty"`
	// Editing: a text field in the page (any frame, cross-origin too) has the
	// focus, as the shell's focus script last reported it (macOS); nil from a
	// shell without one, which pageEditing then asks the page (remote.go).
	Editing *bool `json:"editing,omitempty"`
}

type browserChooser struct {
	Multiple    bool `json:"multiple"`
	Directories bool `json:"directories"`
}

type browserLoadError struct {
	Code        int    `json:"code"`
	Description string `json:"description"`
	Cert        bool   `json:"cert,omitempty"`
	URL         string `json:"url,omitempty"`
}

func (h *agentHub) state(ctx context.Context, view string) (browserState, error) {
	raw, err := h.nativeCall(ctx, view, "state", "")
	if err != nil {
		return browserState{}, err
	}
	var s browserState
	err = json.Unmarshal(raw, &s)
	return s, err
}

// waitView waits for a just-made tab's native view to exist.
func (h *agentHub) waitView(ctx context.Context, view string) error {
	deadline := time.Now().Add(agentBindTimeout)
	for {
		_, err := h.state(ctx, view)
		if !errors.Is(err, errNoView) {
			return err
		}
		if time.Now().After(deadline) {
			return errors.New("右侧栏的浏览器标签没有显示出来：请用户展开右侧栏后再试")
		}
		if err := sleepCtx(ctx, 150*time.Millisecond); err != nil {
			return err
		}
	}
}

// settle waits for what an action started: a navigation if one begins within
// a moment, then its load.
func (h *agentHub) settle(ctx context.Context, view, before string, grace time.Duration) (browserState, error) {
	deadline := time.Now().Add(grace)
	for {
		s, err := h.state(ctx, view)
		if err != nil {
			return s, err
		}
		if s.Loading || s.URL != before {
			return h.waitLoad(ctx, view)
		}
		if time.Now().After(deadline) {
			return s, nil
		}
		if err := sleepCtx(ctx, 100*time.Millisecond); err != nil {
			return s, err
		}
	}
}

func (h *agentHub) waitLoad(ctx context.Context, view string) (browserState, error) {
	deadline := time.Now().Add(agentLoadTimeout)
	for {
		s, err := h.state(ctx, view)
		if err != nil || !s.Loading || time.Now().After(deadline) {
			return s, err
		}
		if err := sleepCtx(ctx, 150*time.Millisecond); err != nil {
			return s, err
		}
	}
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// agentArgs is the union of every op's arguments.
type agentArgs struct {
	URL       string  `json:"url,omitempty"`
	Ref       string  `json:"ref,omitempty"`
	Value     any     `json:"value,omitempty"`
	Key       string  `json:"key,omitempty"`
	Direction string  `json:"direction,omitempty"`
	Amount    float64 `json:"amount,omitempty"`
	Text      string  `json:"text,omitempty"`
	Gone      bool    `json:"gone,omitempty"`
	TimeoutMs int     `json:"timeoutMs,omitempty"`
	MaxChars  int     `json:"maxChars,omitempty"`
	// Human asks for human-like input (pointer path, key-by-key typing) on
	// this action; once used on a site it sticks for the session.
	Human bool        `json:"human,omitempty"`
	Steps []agentStep `json:"steps,omitempty"`
	// Files (upload) are local files to hand the page's file chooser.
	Files []string `json:"files,omitempty"`
	// X/Y (click) is a point in the viewport, CSS pixels from its top-left,
	// for what neither the DOM nor a ref covers.
	X *float64 `json:"x,omitempty"`
	Y *float64 `json:"y,omitempty"`
	// Confirmed: the user approved this publish-like click (the tool asked).
	Confirmed bool `json:"confirmed,omitempty"`
	// Unattended: the tool says this turn was opened by a scheduled task, so
	// nobody is there to ask. Only then does a publish-like click go ahead
	// without asking. A background page alone does not say that: Bot
	// sessions, and sessions the user is not looking at, work in background
	// pages while the user is right there (2026-11-26).
	Unattended bool `json:"unattended,omitempty"`
	// Profile (open) picks the browser profile by name; NewProfile makes it
	// when there is none by that name.
	Profile    string `json:"profile,omitempty"`
	NewProfile bool   `json:"newProfile,omitempty"`
	// AllowCertError (open): open the page past a server certificate error
	// (certallow), when the agent judges the site safe.
	AllowCertError bool `json:"allowCertError,omitempty"`
	// List / Fields / MaxRows (extract): CSS selector of the rows, and each
	// field's selector ("sel", "sel@attr", "@attr", "" for the row's text).
	List    string            `json:"list,omitempty"`
	Fields  map[string]string `json:"fields,omitempty"`
	MaxRows int               `json:"maxRows,omitempty"`
	// From / To (drag): where the button goes down and where it comes up,
	// each a ref or a viewport point. DragSteps / DurationMs: how many moves
	// in between and how long the whole drag takes (0: picked by distance).
	// On the wire DragSteps is "steps" too, a number there rather than
	// run's list (UnmarshalJSON tells them apart).
	From       *agentPoint `json:"from,omitempty"`
	To         *agentPoint `json:"to,omitempty"`
	DragSteps  int         `json:"-"`
	DurationMs int         `json:"durationMs,omitempty"`
}

// agentPoint is one end of a drag: {"ref":"@e6"} for the element's centre,
// or {"x":412,"y":233} in the viewport's CSS pixels from its top-left.
type agentPoint struct {
	Ref string   `json:"ref,omitempty"`
	X   *float64 `json:"x,omitempty"`
	Y   *float64 `json:"y,omitempty"`
}

// UnmarshalJSON reads "steps" as drag's count when it is a number and as
// run's list otherwise; both ops share agentArgs, and the tools call both
// "steps".
func (a *agentArgs) UnmarshalJSON(b []byte) error {
	type plain agentArgs
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(b, &fields); err != nil || fields == nil {
		return json.Unmarshal(b, (*plain)(a))
	}
	raw, has := fields["steps"]
	trimmed := strings.TrimSpace(string(raw))
	if !has || trimmed == "" || trimmed == "null" || trimmed[0] == '[' {
		return json.Unmarshal(b, (*plain)(a))
	}
	var n float64
	if err := json.Unmarshal(raw, &n); err != nil {
		return errors.New("steps 应为数字（drag 中途移动几步）或步骤列表（browser_tab_run）")
	}
	delete(fields, "steps")
	rest, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(rest, (*plain)(a)); err != nil {
		return err
	}
	a.DragSteps = int(n)
	return nil
}

type agentStep struct {
	Op string `json:"op"`
	agentArgs
}

func (s *agentStep) UnmarshalJSON(b []byte) error {
	var op struct {
		Op string `json:"op"`
	}
	if err := json.Unmarshal(b, &op); err != nil {
		return err
	}
	s.Op = op.Op
	return json.Unmarshal(b, &s.agentArgs)
}

// pageShown: session's sidebar shows view now (on is false: no longer).
// A user's own tab counts too (user 12-11: a tab opened by hand in an Agent
// session's sidebar is what the phone wants to see).
func (h *agentHub) pageShown(session, view string, on bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if on {
		if h.shown == nil {
			h.shown = map[string]string{}
		}
		h.shown[session] = view
	} else if h.shown[session] == view {
		delete(h.shown, session)
	}
}

// remoteViewFor is the tab a device works for session: the agent's own, or
// else the one its sidebar shows.
func (h *agentHub) remoteViewFor(session string) (string, error) {
	if view, err := h.viewFor(session); err == nil {
		return view, nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if view, ok := h.shown[session]; ok {
		return view, nil
	}
	return "", errors.New("no tab")
}

func (h *agentHub) viewFor(session string) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	view, ok := h.views[session]
	if !ok {
		return "", errors.New("这个会话还没有打开浏览器：先用 browser_tab_open")
	}
	return view, nil
}

// call runs one tool op for session.
func (h *agentHub) call(ctx context.Context, session, op string, a agentArgs) (any, error) {
	switch op {
	case "open":
		return h.open(ctx, session, a)
	case "run":
		return h.run(ctx, session, a)
	case "close":
		return h.closeTab(session)
	}
	view, err := h.viewFor(session)
	if err != nil {
		return nil, err
	}
	h.touch(view)
	defer h.rest(view)
	if actionOps[op] {
		s, err := h.guard(ctx, view)
		if err != nil {
			return nil, err
		}
		if phrase := h.riskAt(session, hostOf(s.URL)); phrase != "" {
			// A captcha (slider, pick-the-picture) the agent may try a few
			// times itself before handing it over; a block (too many
			// requests, account at risk) it may not touch at all.
			tries, ok := h.riskTry(session, hostOf(s.URL), phrase)
			if !ok {
				return nil, h.riskBlockedError(phrase, tries)
			}
		}
		if err := h.pace(ctx, h.careful(session, view, s, a.Human)); err != nil {
			return nil, err
		}
	}
	switch op {
	case "observe":
		return h.observe(ctx, view, a.MaxChars)
	case "extract":
		// Read-only: selectors in, text and attributes out (browser_agent.js).
		return h.eval(ctx, view, "extract", map[string]any{"list": a.List, "fields": a.Fields, "maxRows": a.MaxRows, "maxChars": a.MaxChars})
	case "click":
		return h.clickAny(ctx, session, view, a)
	case "drag":
		return h.drag(ctx, session, view, a)
	case "hover":
		return h.hover(ctx, session, view, a)
	case "type":
		return h.typeText(ctx, session, view, a)
	case "fill":
		if a.Ref == "" {
			return nil, errors.New("fill 需要 ref")
		}
		return h.fill(ctx, session, view, a.Ref, fmt.Sprint(valueOr(a.Value, "")), a.Human)
	case "select":
		if a.Ref == "" {
			return nil, errors.New("select 需要 ref")
		}
		return h.eval(ctx, view, "select", map[string]any{"ref": a.Ref, "value": valueOr(a.Value, "")})
	case "press":
		return h.press(ctx, view, a.Ref, a.Key)
	case "scroll":
		return h.scroll(ctx, view, a)
	case "upload":
		return h.upload(ctx, session, view, a)
	case "login":
		s, err := h.state(ctx, view)
		if err != nil {
			return nil, err
		}
		return h.login(ctx, session, view, s, a)
	case "wait":
		return h.wait(ctx, view, a)
	case "back", "forward", "reload":
		before, err := h.state(ctx, view)
		if err != nil {
			return nil, err
		}
		h.nativeImpl().Command(h.window(), browserRequest{Op: op, ID: view})
		s, err := h.settle(ctx, view, before.URL, 2*time.Second)
		return pageResult(s), err
	case "screenshot":
		return h.screenshot(ctx, session, view)
	default:
		return nil, fmt.Errorf("不认识的操作 %q", op)
	}
}

func valueOr(v any, def any) any {
	if v == nil {
		return def
	}
	return v
}

func pageResult(s browserState) map[string]any {
	out := map[string]any{"url": s.URL, "title": s.Title}
	if s.Loading {
		out["loading"] = true
	}
	return out
}

// open shows the session's tab, goes to url when given, and reads the page.
func (h *agentHub) open(ctx context.Context, session string, a agentArgs) (any, error) {
	if a.URL != "" && !browserURLAllowed(a.URL) {
		return nil, errors.New("只能打开 http(s) 网址")
	}
	profile := ""
	if a.Profile != "" && h.profiles == nil {
		return nil, errors.New("云电脑上的浏览器只有一个 profile，不能按 profile 打开或新建：不带 profile 再打开")
	}
	if a.Profile != "" {
		pr, ok := h.profiles.lookup(a.Profile)
		switch {
		case ok:
			profile = pr.ID
		case a.NewProfile:
			made, err := h.profiles.create(a.Profile)
			if err != nil {
				return nil, err
			}
			profile = made.ID
			h.pushProfiles(h.window(), "")
		default:
			return nil, fmt.Errorf("没有叫「%s」的 profile。现有：%s。要新建就加 newProfile: true（先问过用户）", a.Profile, strings.Join(h.profiles.names(), "、"))
		}
	}
	view, fresh, err := h.ensure(ctx, session, a.URL, profile)
	if err != nil {
		return nil, err
	}
	revived := false
	if !fresh {
		// The session is bound to a view whose page is gone (the tab still
		// stands, or a background page died): bring the page back instead of
		// answering "closed, open it again" to every open.
		if _, err := h.state(ctx, view); errors.Is(err, errNoView) {
			if view, err = h.revive(ctx, session, view, a.URL, profile); err != nil {
				return nil, err
			}
			fresh, revived = true, true
		}
	}
	h.touch(view)
	defer h.rest(view)
	if fresh {
		if err := h.waitView(ctx, view); err != nil {
			if revived {
				// The tab did not bring its page back either: forget the binding
				// here (a background page is then made anew; a tab the page still
				// holds binds again and gets one more revive).
				h.pageUnbind(view)
			}
			return nil, err
		}
		if a.URL != "" {
			if _, err := h.settle(ctx, view, "", 3*time.Second); err != nil {
				return nil, err
			}
		}
	} else if a.URL != "" {
		before, err := h.state(ctx, view)
		if err != nil {
			return nil, err
		}
		if before.TakenOver {
			return nil, h.takenOverError()
		}
		if err := h.pace(ctx, h.careful(session, view, before, false)); err != nil {
			return nil, err
		}
		if profile != "" && before.Profile != profile {
			h.nativeImpl().Command(h.window(), browserRequest{Op: browserOpProfileSwitch, ID: view, Profile: profile})
		}
		h.nativeImpl().Command(h.window(), browserRequest{Op: browserOpLoad, ID: view, URL: a.URL})
		if _, err := h.settle(ctx, view, before.URL, 3*time.Second); err != nil {
			return nil, err
		}
	}
	s, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	if s.LoadError != nil && s.LoadError.Cert && a.AllowCertError {
		h.nativeImpl().Command(h.window(), browserRequest{Op: browserOpCertAllow, ID: view, URL: s.LoadError.URL})
		if s, err = h.settle(ctx, view, "", 3*time.Second); err != nil {
			return nil, err
		}
	}
	if s.LoadError != nil {
		return loadErrorResult(*s.LoadError, a.AllowCertError), nil
	}
	if !fresh && a.URL == "" && profile != "" && s.Profile != profile {
		h.nativeImpl().Command(h.window(), browserRequest{Op: browserOpProfileSwitch, ID: view, Profile: profile})
		if s, err = h.settle(ctx, view, s.URL, 3*time.Second); err != nil {
			return nil, err
		}
	}
	if s.URL == "" || s.URL == "about:blank" {
		text := "浏览器标签已打开（空白页）：用 browser_tab_open 带上 url 打开网页"
		if line := h.profileLine(s.Profile); line != "" {
			text = line + "\n" + text
		}
		return map[string]any{"opened": true, "text": text}, nil
	}
	return h.observe(ctx, view, a.MaxChars)
}

// revive brings back the page of a view the session is bound to but whose
// page is gone. A background page is made anew; a tab is asked to show itself
// again (its place is what creates the page, and it only resends that when
// the place changes), with url to load. The caller waits for the page.
func (h *agentHub) revive(ctx context.Context, session, view, url, profile string) (string, error) {
	log.Printf("browser: page of %s (%s) is gone; opening it again", view, session)
	if h.cloud || strings.HasPrefix(view, backgroundPrefix) {
		h.pageUnbind(view)
		made, _, err := h.background(session, url, profile)
		return made, err
	}
	win := h.window()
	native := h.nativeImpl()
	if win == nil || native == nil {
		return "", errNoPage
	}
	arg, _ := json.Marshal(map[string]any{"view": view, "url": url, "profile": profile})
	native.EvalHost(win, "window.__qiaoBrowserRevive&&window.__qiaoBrowserRevive("+string(arg)+")")
	return view, nil
}

// loadErrorResult tells the agent a page did not open; for a certificate
// error, when it may open it anyway (allowCertError) and when not.
func loadErrorResult(e browserLoadError, tried bool) map[string]any {
	text := fmt.Sprintf("页面没有打开：%s", e.Description)
	if e.URL != "" {
		text += "（" + e.URL + "）"
	}
	switch {
	case e.Cert && tried:
		text += "。已经按「仍要访问」再打开过，还是打不开：告诉用户网站打不开，别再试"
	case e.Cert:
		text += "。这是网站证书的问题（过期、不受信任或和网址不符），网站可能不是它声称的那个。" +
			"你确定可信（用户自己的内网 / 公司系统、测试站、用户点名要访问的、熟悉的网站证书刚过期）就用 browser_tab_open 带同一个 url 和 allowCertError: true 再打开；" +
			"陌生网站、要登录或付款的网站别这样做，先问用户（用户也可以点浏览器警告条右边的「仍要访问」）"
	}
	return map[string]any{"loadError": e, "text": text}
}

// profileLine heads a page with the tab's profile and, when there are
// several, all of them: the agent can work through accounts one by one
// ("发到三个号") without guessing names.
func (h *agentHub) profileLine(id string) string {
	if h.profiles == nil {
		return ""
	}
	name := h.profiles.nameOf(id)
	if name == "" {
		return ""
	}
	line := "profile: " + name
	if all := h.profiles.names(); len(all) > 1 {
		line += "（全部 profile：" + strings.Join(all, "、") + "；换号用 browser_tab_open 带 profile）"
	}
	return line
}

// profileName is the name of profile id ("" without profiles).
func (h *agentHub) profileName(id string) string {
	if h.profiles == nil {
		return ""
	}
	return h.profiles.nameOf(id)
}

// observe reads the page and heads it with the tab's profile.
func (h *agentHub) observe(ctx context.Context, view string, maxChars int) (any, error) {
	raw, err := h.eval(ctx, view, "observe", map[string]any{"maxChars": maxChars})
	if err != nil {
		return nil, err
	}
	var page map[string]any
	if err := json.Unmarshal(raw, &page); err != nil {
		return raw, nil
	}
	if s, err := h.state(ctx, view); err == nil {
		if name := h.profileName(s.Profile); name != "" {
			page["profile"] = name
			if text, ok := page["text"].(string); ok {
				page["text"] = h.profileLine(s.Profile) + "\n" + text
			}
		}
	}
	var refs map[string]refDesc
	if b, err := json.Marshal(page["refs"]); err == nil {
		_ = json.Unmarshal(b, &refs)
	}
	h.rememberRefs(view, refs)
	delete(page, "refs")
	risk, _ := page["risk"].(string)
	delete(page, "risk")
	sensitive, _ := page["sensitive"].(bool)
	delete(page, "sensitive")
	h.setSensitive(view, sensitive)
	if s, err := h.state(ctx, view); err == nil {
		session := h.sessionOf(view)
		host := hostOf(s.URL)
		if risk != "" {
			tries := h.noteRisk(session, host, risk)
			text, _ := page["text"].(string)
			if riskTryable(risk) && tries < maxRiskTries {
				page["text"] = text + "\n⚠ " + h.riskTryText(risk, tries) + "\n"
			} else {
				page["text"] = text + "\n⚠ 页面出现了「" + risk + "」：先停下，" + h.handoffText() + "；处理完再 observe 继续；没人在场（定时任务）就停下，在回复里写清楚卡在哪。这个网站接下来会自动放慢。\n"
			}
		} else {
			h.clearRisk(session, host)
		}
		// The sign-in boxes, in a cross-origin frame too (frames.go): a password box there counts
		// as one on the page, so Qiao puts the password card up by itself as on any sign-in page.
		// The frames are searched only when the page shows one it cannot read (ads are frames too).
		if !h.cloud {
			text, _ := page["text"].(string)
			if f, err := h.credFieldsIn(ctx, view, strings.Contains(text, crossFrameMark)); err == nil {
				if f.Frame != "" && f.Pass != "" {
					page["password"] = true
				}
				if hint := h.credentialHint(session, host, f); hint != "" {
					if text, ok := page["text"].(string); ok {
						page["text"] = text + hint
					}
				}
			}
		}
	}
	if section := h.screenSection(ctx, view, page); section != "" {
		if text, ok := page["text"].(string); ok {
			page["text"] = text + section
		}
	}
	delete(page, "blind")
	delete(page, "sparse")
	return page, nil
}

// ── Reading the screen ─────────────────────────────────────────────────
//
// What the DOM cannot read (a canvas, a cross-origin frame, a page drawn
// with images) is read off a screenshot with the Mac's text recognition,
// automatically: observe adds the recognised text and where it is, and a
// click by text that finds nothing in the DOM clicks the recognised text
// with the virtual mouse.

type ocrBox struct {
	Text       string  `json:"text"`
	X          float64 `json:"x"`
	Y          float64 `json:"y"`
	W          float64 `json:"w"`
	H          float64 `json:"h"`
	Confidence float64 `json:"confidence"`
}

type viewRect struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
	Kind string  `json:"kind"`
}

const maxScreenLines = 80

func (h *agentHub) ocr(ctx context.Context, view string) ([]ocrBox, error) {
	raw, err := h.nativeCall(ctx, view, "ocr", "")
	if err != nil && strings.Contains(err.Error(), "ocr-no-chinese") {
		// No Chinese on this computer's recognizer (Windows without the
		// language): a vision model reads it, else the recognizer in the
		// language it has.
		boxes, verr := h.visionOCR(ctx, view)
		if verr == nil {
			return boxes, nil
		}
		log.Printf("browser: vision model reading the screen: %v", verr)
		raw, err = h.nativeCall(ctx, view, "ocr", `{"any":true}`)
	}
	if err != nil {
		return nil, err
	}
	var boxes []ocrBox
	err = json.Unmarshal(raw, &boxes)
	return boxes, err
}

// visionOCR reads the screen with a vision model (browser_vision.go). The
// last picture's answer is kept per view: an unchanged screen is not sent
// again.
func (h *agentHub) visionOCR(ctx context.Context, view string) ([]ocrBox, error) {
	client, model, err := visionReader()
	if err != nil {
		return nil, err
	}
	raw, err := h.nativeCall(ctx, view, "snapshot", `{"marks":[]}`)
	if err != nil {
		return nil, err
	}
	var shot struct {
		Data      string  `json:"data"`
		Width     float64 `json:"width"`
		Height    float64 `json:"height"`
		ViewWidth float64 `json:"viewWidth"`
	}
	if err := json.Unmarshal(raw, &shot); err != nil || shot.Data == "" || shot.Width <= 0 {
		return nil, errors.New("截图失败")
	}
	viewW := shot.ViewWidth
	if viewW <= 0 {
		viewW = shot.Width
	}
	viewH := shot.Height * viewW / shot.Width
	sum := sha256.Sum256([]byte(shot.Data))
	h.mu.Lock()
	if c, ok := h.visionSeen[view]; ok && c.sum == sum {
		h.mu.Unlock()
		return c.boxes, nil
	}
	h.mu.Unlock()
	boxes, err := client.read(ctx, model, shot.Data, viewW, viewH)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	if h.visionSeen == nil {
		h.visionSeen = map[string]visionSeen{}
	}
	h.visionSeen[view] = visionSeen{sum: sum, boxes: boxes}
	h.mu.Unlock()
	return boxes, nil
}

type visionSeen struct {
	sum   [32]byte
	boxes []ocrBox
}

// screenSection is observe's addition for the parts of the page the DOM
// cannot read, or "" when there are none (or the screen cannot be read).
func (h *agentHub) screenSection(ctx context.Context, view string, page map[string]any) string {
	var spots []viewRect
	if b, err := json.Marshal(page["blind"]); err == nil {
		_ = json.Unmarshal(b, &spots)
	}
	sparse, _ := page["sparse"].(bool)
	if len(spots) == 0 && !sparse {
		return ""
	}
	boxes, err := h.ocr(ctx, view)
	if err != nil || len(boxes) == 0 {
		return ""
	}
	var lines []string
	for _, b := range boxes {
		cx, cy := b.X+b.W/2, b.Y+b.H/2
		if !sparse && !insideAny(spots, cx, cy) {
			continue
		}
		lines = append(lines, fmt.Sprintf("- %q (%d,%d)", strings.TrimSpace(b.Text), int(cx), int(cy)))
		if len(lines) >= maxScreenLines {
			lines = append(lines, "- …（更多文字没列出）")
			break
		}
	}
	if len(lines) == 0 {
		return ""
	}
	why := "页面里有 DOM 读不到的区域（画布或跨域内嵌页）"
	if sparse {
		why = "这个页面能从 DOM 读到的内容很少（可能是画出来的界面）"
	}
	return "\n屏幕识别：" + why + "，下面是从截图认出的文字和位置（视口坐标）。点它们用 browser_tab_act 的 click + text，或 click + x/y：\n" + strings.Join(lines, "\n") + "\n"
}

func insideAny(spots []viewRect, x, y float64) bool {
	for _, r := range spots {
		if x >= r.X && x <= r.X+r.W && y >= r.Y && y <= r.Y+r.H {
			return true
		}
	}
	return false
}

func normText(s string) string {
	return strings.ToLower(strings.Join(strings.Fields(s), ""))
}

// matchBox finds the recognised text that best matches text: the exact text
// first, then a box containing it; among equals the most confident.
func matchBox(boxes []ocrBox, text string) (ocrBox, bool) {
	want := normText(text)
	if want == "" {
		return ocrBox{}, false
	}
	best, rank := ocrBox{}, 0
	for _, b := range boxes {
		got := normText(b.Text)
		r := 0
		switch {
		case got == want:
			r = 2
		case strings.Contains(got, want):
			r = 1
		}
		if r > rank || (r == rank && r > 0 && b.Confidence > best.Confidence) {
			best, rank = b, r
		}
	}
	if rank == 0 {
		return ocrBox{}, false
	}
	// A box holding more than the text: aim at where the text sits in it,
	// assuming even character widths.
	if rank == 1 {
		runes := []rune(normText(best.Text))
		at := strings.Index(normText(best.Text), want)
		start := len([]rune(normText(best.Text)[:at]))
		n := len([]rune(want))
		if len(runes) > 0 {
			cw := best.W / float64(len(runes))
			best.X += cw * float64(start)
			best.W = cw * float64(n)
		}
	}
	return best, true
}

// targetLabel is what the click target says: the ref's name, the text, or
// the name of what is at the point.
func (h *agentHub) targetLabel(ctx context.Context, view string, a agentArgs) string {
	var raw json.RawMessage
	var err error
	switch {
	case a.Ref != "":
		raw, err = h.eval(ctx, view, "describe", map[string]any{"ref": a.Ref})
	case a.X != nil && a.Y != nil:
		raw, err = h.eval(ctx, view, "nameAt", map[string]any{"x": *a.X, "y": *a.Y})
	default:
		return a.Text
	}
	var d struct {
		Name string `json:"name"`
	}
	if err != nil || json.Unmarshal(raw, &d) != nil {
		return a.Text
	}
	return d.Name
}

// clickAny clicks by ref, by visible text (the DOM first, then the screen),
// or at a point.
func (h *agentHub) clickAny(ctx context.Context, session, view string, a agentArgs) (any, error) {
	// Publish-like clicks wait for the user's OK; only a scheduled run
	// (Unattended, said by the tool) goes ahead without asking.
	if !a.Confirmed {
		if label := h.targetLabel(ctx, view, a); publishWords.MatchString(label) {
			// On the cloud computer the user may be watching from the phone
			// even in a scheduled run: always ask there.
			if h.cloud || !a.Unattended {
				s, err := h.state(ctx, view)
				if err != nil {
					return nil, err
				}
				// The tool asks the user (an approval card) and calls again
				// with confirmed set.
				c := map[string]any{"label": label, "title": s.Title, "url": s.URL}
				// Which account is about to publish, when there is more than one.
				if h.profiles != nil && len(h.profiles.names()) > 1 {
					c["profile"] = h.profiles.nameOf(h.profiles.storeFor(s.Profile))
				}
				return map[string]any{"confirm": c}, nil
			}
			out, err := h.clickTarget(ctx, session, view, a)
			if m, ok := out.(map[string]any); ok {
				m["note"] = "定时任务里没人可问，直接点了「" + label + "」"
			}
			return out, err
		}
	}
	return h.clickTarget(ctx, session, view, a)
}

// clickTarget clicks by ref, text or point (clickAny without the checks).
func (h *agentHub) clickTarget(ctx context.Context, session, view string, a agentArgs) (any, error) {
	switch {
	case a.Ref != "":
		return h.click(ctx, session, view, a.Ref, a.Human)
	case a.X != nil && a.Y != nil:
		return h.pointClick(ctx, session, view, *a.X, *a.Y, a.Human, "")
	case a.Text != "":
		raw, err := h.eval(ctx, view, "findText", map[string]any{"text": a.Text})
		if err != nil {
			return nil, err
		}
		var found struct {
			Ref *string `json:"ref"`
		}
		_ = json.Unmarshal(raw, &found)
		if found.Ref != nil && *found.Ref != "" {
			out, err := h.click(ctx, session, view, *found.Ref, a.Human)
			if m, ok := out.(map[string]any); ok {
				m["target"] = "@" + *found.Ref
			}
			return out, err
		}
		boxes, err := h.ocr(ctx, view)
		if err != nil {
			return nil, fmt.Errorf("页面里没找到「%s」，屏幕也读不了：%v", a.Text, err)
		}
		box, ok := matchBox(boxes, a.Text)
		if !ok {
			return nil, fmt.Errorf("页面里没找到「%s」（DOM 和屏幕识别都没有）：先 browser_tab_observe 看看页面上的字，或者滚动后再试", a.Text)
		}
		return h.pointClick(ctx, session, view, box.X+box.W/2, box.Y+box.H/2, a.Human, box.Text)
	default:
		return nil, errors.New("click 需要 ref、text 或 x/y 之一")
	}
}

// hoverSettle: how long a hover waits for menus that open under the pointer
// (CSS :hover, mouseenter handlers, often with a short transition) before it
// reads the page.
const hoverSettle = 400 * time.Millisecond

// hover moves the virtual mouse onto a ref, a text or a point and leaves it
// there, without clicking: rows whose actions (edit, delete, visibility)
// show only under the pointer reveal them. It answers with the page as it
// is then (observe), so the agent sees what appeared. No script fallback:
// CSS :hover follows the real pointer only.
func (h *agentHub) hover(ctx context.Context, session, view string, a agentArgs) (any, error) {
	before, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	var x, y float64
	target := ""
	switch {
	case a.Ref != "":
		ref := a.Ref
		raw, err := h.eval(ctx, view, "resolve", map[string]any{"ref": ref})
		if err != nil {
			return nil, err
		}
		var at resolved
		if err := json.Unmarshal(raw, &at); err != nil {
			return nil, err
		}
		if at.VW > 0 && (at.X < 0 || at.Y < 0 || at.X >= at.VW || at.Y >= at.VH) {
			return nil, fmt.Errorf("%s 不在可见区域里：先 scroll 让它露出来再 hover", "@"+strings.TrimPrefix(ref, "@"))
		}
		x, y, target = at.X, at.Y, "@"+strings.TrimPrefix(ref, "@")
	case a.X != nil && a.Y != nil:
		x, y, target = *a.X, *a.Y, fmt.Sprintf("(%d,%d)", int(*a.X), int(*a.Y))
	case a.Text != "":
		raw, err := h.eval(ctx, view, "findText", map[string]any{"text": a.Text})
		if err != nil {
			return nil, err
		}
		var found struct {
			Ref *string `json:"ref"`
		}
		_ = json.Unmarshal(raw, &found)
		if found.Ref != nil && *found.Ref != "" {
			return h.hover(ctx, session, view, agentArgs{Ref: *found.Ref, Human: a.Human, MaxChars: a.MaxChars})
		}
		boxes, err := h.ocr(ctx, view)
		if err != nil {
			return nil, fmt.Errorf("页面里没找到「%s」，屏幕也读不了：%v", a.Text, err)
		}
		box, ok := matchBox(boxes, a.Text)
		if !ok {
			return nil, fmt.Errorf("页面里没找到「%s」（DOM 和屏幕识别都没有）：先 browser_tab_observe 看看页面上的字，或者滚动后再试", a.Text)
		}
		x, y, target = box.X+box.W/2, box.Y+box.H/2, fmt.Sprintf("屏幕上的「%s」(%d,%d)", box.Text, int(box.X+box.W/2), int(box.Y+box.H/2))
	default:
		return nil, errors.New("hover 需要 ref、text 或 x/y 之一")
	}
	human := h.careful(session, view, before, a.Human)
	payload, _ := json.Marshal(map[string]any{"x": x, "y": y, "human": human})
	if _, err := h.nativeCall(ctx, view, "hover", string(payload)); err != nil {
		return nil, fmt.Errorf("鼠标移不过去 %s：%v（悬停只能用虚拟鼠标：Qiao 窗口在后台或网页被挡住时做不了，换成直接点目标试试）", target, err)
	}
	if err := sleepCtx(ctx, hoverSettle); err != nil {
		return nil, err
	}
	page, err := h.observe(ctx, view, a.MaxChars)
	if err != nil {
		return nil, err
	}
	if m, ok := page.(map[string]any); ok {
		m["hovered"] = target
		m["method"] = inputMethod(human)
	}
	return page, nil
}

// pointClick clicks the virtual mouse at a viewport point.
func (h *agentHub) pointClick(ctx context.Context, session, view string, x, y float64, asked bool, seen string) (any, error) {
	before, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	human := h.careful(session, view, before, asked)
	payload, _ := json.Marshal(map[string]any{"x": x, "y": y, "human": human})
	if _, err := h.nativeCall(ctx, view, "click", string(payload)); err != nil {
		return nil, fmt.Errorf("点不了 (%d,%d)：%v", int(x), int(y), err)
	}
	s, err := h.settle(ctx, view, before.URL, 800*time.Millisecond)
	out := pageResult(s)
	out["method"] = inputMethod(human)
	noteChooser(out, before, s)
	out["target"] = fmt.Sprintf("(%d,%d)", int(x), int(y))
	if seen != "" {
		out["target"] = fmt.Sprintf("屏幕上的「%s」(%d,%d)", seen, int(x), int(y))
	}
	return out, err
}

// dragPoint is a resolved end of a drag, in the viewport's CSS pixels.
type dragPoint struct {
	X, Y  float64
	Label string // what the result calls it: "@e6" or "(412,233)"
	Note  string // something the agent should hear about it ("" when fine)
}

// dragEnd turns one end of a drag into a point. A ref is the element's
// centre; scroll lets the page bring it into view first (only when both
// ends are refs: a scroll would move a point the agent read off the screen).
func (h *agentHub) dragEnd(ctx context.Context, view, which string, p *agentPoint, scroll bool) (dragPoint, error) {
	if p.Ref == "" && p.X == nil && p.Y == nil {
		return dragPoint{}, fmt.Errorf("drag 的%s要么给 ref（如 {\"ref\":\"@e6\"}），要么给 x 和 y（如 {\"x\":412,\"y\":233}）", which)
	}
	if p.Ref != "" && (p.X != nil || p.Y != nil) {
		return dragPoint{}, fmt.Errorf("drag 的%s只能二选一：ref 或 x/y，不要同时给", which)
	}
	if p.Ref == "" {
		if p.X == nil || p.Y == nil {
			return dragPoint{}, fmt.Errorf("drag 的%s用坐标时 x 和 y 都要给", which)
		}
		x, y := *p.X, *p.Y
		if x < 0 || y < 0 {
			return dragPoint{}, fmt.Errorf("drag 的%s (%d,%d) 在视口外：坐标从左上角 0,0 算起，不能是负数", which, int(x), int(y))
		}
		return dragPoint{X: x, Y: y, Label: fmt.Sprintf("(%d,%d)", int(x), int(y))}, nil
	}
	raw, err := h.eval(ctx, view, "resolve", map[string]any{"ref": p.Ref, "stay": !scroll})
	if err != nil {
		return dragPoint{}, err
	}
	var at resolved
	if err := json.Unmarshal(raw, &at); err != nil {
		return dragPoint{}, err
	}
	ref := "@" + strings.TrimPrefix(p.Ref, "@")
	if at.Disabled && which == "起点" {
		return dragPoint{}, fmt.Errorf("%s 是禁用状态，拖不动", ref)
	}
	if at.X < 0 || at.Y < 0 || (at.VW > 0 && at.X >= at.VW) || (at.VH > 0 && at.Y >= at.VH) {
		return dragPoint{}, fmt.Errorf("drag 的%s %s 不在可见区域里：先 scroll 让它和另一端都露出来再拖", which, ref)
	}
	out := dragPoint{X: at.X, Y: at.Y, Label: ref}
	if !at.Hit && which == "起点" {
		out.Note = fmt.Sprintf("起点 %s 的中心被别的东西挡住了，按下落在挡住它的元素上", ref)
	}
	return out, nil
}

// dragSteps is how many moves a drag makes between press and release when
// the agent did not say: more for longer drags, 8 to 12.
func dragSteps(distance float64) int {
	return int(math.Min(12, math.Max(8, math.Ceil(distance/30))))
}

// drag holds the left button down at from, moves to to in steps and lets
// go there, with the virtual mouse (slider thumbs, drawing on a canvas,
// sortable lists that follow mousedown / mousemove / mouseup). No script
// fallback: a drag the page did not get fails loudly instead of turning
// into a click.
func (h *agentHub) drag(ctx context.Context, session, view string, a agentArgs) (any, error) {
	if a.From == nil || a.To == nil {
		return nil, errors.New(`drag 需要 from 和 to 两个端点，各写成 {"ref":"@e6"} 或 {"x":412,"y":233}（视口 CSS 像素，左上角 0,0）`)
	}
	scroll := a.From.Ref != "" && a.To.Ref != ""
	from, err := h.dragEnd(ctx, view, "起点", a.From, scroll)
	if err != nil {
		return nil, err
	}
	to, err := h.dragEnd(ctx, view, "终点", a.To, false)
	if err != nil {
		return nil, err
	}
	distance := math.Hypot(to.X-from.X, to.Y-from.Y)
	if distance < 2 {
		return nil, fmt.Errorf("起点 %s 和终点 %s 几乎是同一个点（相距不到 2 像素），拖不出效果：是想点一下吗？那就用 click", from.Label, to.Label)
	}
	before, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	human := h.careful(session, view, before, a.Human)
	steps := a.DragSteps
	if steps <= 0 {
		steps = dragSteps(distance)
	}
	steps = min(steps, 100)
	duration := a.DurationMs
	if duration <= 0 {
		duration = 500
		if human {
			duration = 900
		}
	}
	duration = max(100, min(duration, 5000))
	payload, _ := json.Marshal(map[string]any{
		"from":  map[string]float64{"x": from.X, "y": from.Y},
		"to":    map[string]float64{"x": to.X, "y": to.Y},
		"steps": steps, "durationMs": duration, "human": human,
	})
	if _, err := h.nativeCall(ctx, view, "drag", string(payload)); err != nil {
		if err.Error() == "outside" {
			return nil, fmt.Errorf("拖不了 %s → %s：有一端在视口外（坐标从左上角 0,0 算起，要小于视口的宽和高）；先 browser_tab_screenshot 看看坐标", from.Label, to.Label)
		}
		return nil, fmt.Errorf("拖不了 %s → %s：%v", from.Label, to.Label, err)
	}
	s, err := h.settle(ctx, view, before.URL, 800*time.Millisecond)
	out := pageResult(s)
	out["method"] = inputMethod(human)
	out["from"] = fmt.Sprintf("(%d,%d)", int(from.X), int(from.Y))
	out["to"] = fmt.Sprintf("(%d,%d)", int(to.X), int(to.Y))
	if from.Note != "" {
		out["note"] = from.Note
	}
	return out, err
}

// typeText types into what has focus (after clicking ref or text, when
// given) with the virtual keyboard: for fields fill cannot reach, inside a
// canvas editor or a cross-origin frame.
func (h *agentHub) typeText(ctx context.Context, session, view string, a agentArgs) (any, error) {
	text := fmt.Sprint(valueOr(a.Value, ""))
	if text == "" {
		return nil, errors.New("type 需要 value（要输入的文字）")
	}
	before, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	if a.Ref != "" || a.Text != "" || (a.X != nil && a.Y != nil) {
		focus := a
		focus.Value = nil
		focus.Confirmed = true
		if _, err := h.clickAny(ctx, session, view, focus); err != nil {
			return nil, err
		}
	}
	human := h.careful(session, view, before, a.Human)
	h.focusPage(view, true)
	defer h.focusPage(view, false)
	if pasteLike(text) {
		// Long or machine text (JSON, keys, code) goes in as one block, as a
		// person pastes it: typed key by key it takes minutes, and editors
		// auto-close brackets and indent each line. The page's own paste
		// handling first; else the whole text inserted at once.
		if raw, err := h.eval(ctx, view, "paste", map[string]any{"text": text}); err == nil {
			var p struct {
				OK bool `json:"ok"`
			}
			if json.Unmarshal(raw, &p) == nil && p.OK {
				return map[string]any{"ok": true, "method": "paste"}, nil
			}
		}
		payload, _ := json.Marshal(map[string]any{"text": text, "whole": true})
		if _, err := h.nativeCall(ctx, view, "type", string(payload)); err != nil {
			return nil, fmt.Errorf("打不了字：%v", err)
		}
		return map[string]any{"ok": true, "method": "insert"}, nil
	}
	payload, _ := json.Marshal(map[string]any{"text": text, "human": human})
	if _, err := h.nativeCall(ctx, view, "type", string(payload)); err != nil {
		return nil, fmt.Errorf("打不了字：%v", err)
	}
	return map[string]any{"ok": true, "method": inputMethod(human)}, nil
}

// pasteLike: text a person would paste rather than type: longer than a
// short field, several lines, or with brackets, quotes and the like that
// code editors auto-close while typing.
func pasteLike(text string) bool {
	return utf8.RuneCountInString(text) > typedLimit || strings.ContainsAny(text, "\n\r\t{}[]<>`\\")
}

// pushProfiles sends the profile list to the page (window.__qiaoBrowserProfiles),
// with an error to show when a change was refused.
func (h *agentHub) pushProfiles(win Window, problem string) {
	native := h.nativeImpl()
	if win == nil || native == nil || h.profiles == nil {
		return
	}
	list := h.profiles.snapshot()
	b, _ := json.Marshal(map[string]any{"profiles": list.Profiles, "default": list.Default, "supported": native.ProfilesSupported(), "error": problem})
	native.EvalHost(win, "window.__qiaoBrowserProfiles&&window.__qiaoBrowserProfiles("+string(b)+")")
}

// pageProfiles runs a profile change the page asked for and answers with
// the new list.
func (h *agentHub) pageProfiles(win Window, req browserRequest) {
	native := h.nativeImpl()
	problem := ""
	switch req.Op {
	case browserOpProfileCreate:
		pr, err := h.profiles.create(req.Name)
		if err != nil {
			problem = err.Error()
			break
		}
		log.Printf("browser: profile created id=%s name=%q tab=%q", pr.ID, pr.Name, req.ID)
		if req.ID != "" && native != nil && win != nil {
			_ = h.profiles.setDefault(pr.ID)
			native.Command(win, browserRequest{Op: browserOpProfileSwitch, ID: req.ID, Profile: pr.ID})
		}
	case browserOpProfileRename:
		if err := h.profiles.rename(req.Profile, req.Name); err != nil {
			problem = err.Error()
		}
	case browserOpProfileDelete:
		fallback, err := h.profiles.remove(req.Profile)
		if err != nil {
			problem = err.Error()
			break
		}
		if native != nil {
			native.DropProfile(req.Profile, fallback)
		}
	}
	h.pushProfiles(win, problem)
}

type resolved struct {
	X        float64 `json:"x"`
	Y        float64 `json:"y"`
	Hit      bool    `json:"hit"`
	Disabled bool    `json:"disabled"`
	Name     string  `json:"name"`
	// VW / VH: the viewport's size in CSS pixels (0 from an older page).
	VW float64 `json:"vw"`
	VH float64 `json:"vh"`
}

func hostOf(pageURL string) string {
	if u, err := url.Parse(pageURL); err == nil {
		return strings.ToLower(u.Hostname())
	}
	return ""
}

// strictSites score how input looks: steps there are always careful.
var strictSites = []string{
	"xiaohongshu.com", "douyin.com", "weibo.com", "taobao.com", "tmall.com", "jd.com", "pinduoduo.com", "yangkeduo.com",
	"bilibili.com", "zhihu.com", "kuaishou.com", "weixin.qq.com", "alipay.com", "12306.cn",
	"instagram.com", "facebook.com", "x.com", "twitter.com", "linkedin.com", "tiktok.com", "amazon.com", "paypal.com",
}

func strictSite(host string) bool {
	for _, site := range strictSites {
		if host == site || strings.HasSuffix(host, "."+site) {
			return true
		}
	}
	return strings.Contains(host, "bank")
}

// careful says whether a step goes slower and more like a hand: asked for
// (an action's human: true), on a platform known to score input, on a site
// that showed a risk prompt this session, or on a page with a password field
// or a publish-like button.
func (h *agentHub) careful(session, view string, s browserState, asked bool) bool {
	if asked {
		return true
	}
	host := hostOf(s.URL)
	if host != "" && strictSite(host) {
		return true
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.wary[session][host] || h.sensitive[view]
}

func (h *agentHub) setSensitive(view string, on bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sensitive[view] = on
}

// noteRisk records a risk prompt on a site (seen by an observe): actions
// there wait, and the site stays careful for the session. A captcha still
// up after the agent acted on it is one failed try; the count comes back.
func (h *agentHub) noteRisk(session, host, phrase string) int {
	if host == "" {
		return 0
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.risks[session] == nil {
		h.risks[session] = map[string]string{}
	}
	if h.wary[session] == nil {
		h.wary[session] = map[string]bool{}
	}
	if h.riskTries == nil {
		h.riskTries = map[string]map[string]int{}
		h.riskActed = map[string]map[string]bool{}
	}
	if h.riskTries[session] == nil {
		h.riskTries[session] = map[string]int{}
		h.riskActed[session] = map[string]bool{}
	}
	h.risks[session][host] = phrase
	h.wary[session][host] = true
	if h.riskActed[session][host] {
		h.riskActed[session][host] = false
		h.riskTries[session][host]++
	}
	return h.riskTries[session][host]
}

func (h *agentHub) clearRisk(session, host string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.risks[session], host)
	delete(h.riskTries[session], host)
	delete(h.riskActed[session], host)
}

// riskTry lets an action through on a page with a captcha up while tries
// are left (marking that the agent acted on it); tries is how many failed.
func (h *agentHub) riskTry(session, host, phrase string) (int, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	tries := h.riskTries[session][host]
	if !riskTryable(phrase) || tries >= maxRiskTries {
		return tries, false
	}
	if h.riskActed == nil {
		h.riskActed = map[string]map[string]bool{}
	}
	if h.riskActed[session] == nil {
		h.riskActed[session] = map[string]bool{}
	}
	h.riskActed[session][host] = true
	return tries, true
}

// maxRiskTries: failed tries at a captcha before it goes to the user.
const maxRiskTries = 3

// riskTryablePattern: the prompts that are a puzzle to solve (drag a
// slider, pick pictures), not a block — "too many requests", "unusual
// traffic", "account at risk" are not tried again.
var riskTryablePattern = regexp.MustCompile(`(?i)(滑块|滑动验证|安全验证|请完成|人机验证|verify|robot|security check|captcha)`)

func riskTryable(phrase string) bool {
	return riskTryablePattern.MatchString(phrase)
}

func (h *agentHub) riskTryText(phrase string, tries int) string {
	return fmt.Sprintf("页面出现了验证「%s」：先自己试，还能试 %d 次。滑块：browser_tab_act action=drag，from 是把手、to 是缺口（先 browser_tab_screenshot 看缺口在哪，human: true）；点选题（点最小的、点某类图、按顺序点字）：先 browser_tab_screenshot 看清楚，再 browser_tab_act action=click 按截图里的 x/y 一个个点；做完 browser_tab_observe 看验证还在不在（还在就算一次没过，换个位置再试）。%d 次都没过，或者要短信、扫码、密码，再%s", phrase, maxRiskTries-tries, maxRiskTries, h.handoffText())
}

func (h *agentHub) riskBlockedError(phrase string, tries int) error {
	if riskTryable(phrase) {
		return fmt.Errorf("验证「%s」已经自己试了 %d 次没过：别再试了，%s", phrase, tries, h.handoffText())
	}
	return h.riskError(phrase)
}

func (h *agentHub) riskAt(session, host string) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.risks[session][host]
}

// sessionOf is the session a view is bound to, "" if none.
func (h *agentHub) sessionOf(view string) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s, v := range h.views {
		if v == view {
			return s
		}
	}
	return ""
}

// pace pauses before a step, as someone looking at the page would: a
// moment, longer when careful.
func (h *agentHub) pace(ctx context.Context, careful bool) error {
	lo, hi := h.paceMin/3, h.paceMax/3
	if careful {
		lo, hi = h.paceMin, h.paceMax
	}
	if hi <= 0 {
		return nil
	}
	return sleepCtx(ctx, lo+time.Duration(mrand.Int63n(int64(hi-lo)+1)))
}

// focusPage lends the page the keyboard focus while the virtual keyboard
// types (focus and blur events, document.hasFocus(), as under a user's
// hand) and gives it back right after. A parked page has nothing to lend.
func (h *agentHub) focusPage(view string, on bool) {
	payload := `{"on":false,"delay":0.4}`
	if on {
		payload = `{"on":true}`
	}
	_, _ = h.nativeCall(context.Background(), view, "focus", payload)
}

// publishWords name buttons whose click publishes, submits, pays or deletes
// something the user cannot take back; such a click waits for the user's OK
// when someone can give it. Erring on asking once too often is fine.
var publishWords = regexp.MustCompile(`(?i)发布|发表|投稿|提交|发送|付款|支付|购买|下单|结算|确认订单|转账|删除|注销|publish|post|submit|send|pay|buy|purchase|checkout|place order|delete`)

func inputMethod(human bool) string {
	if human {
		return "human"
	}
	return "native"
}

// virtualClick sends a click to the ref's centre through the virtual mouse
// and reports whether the page saw a trusted mousedown or click on it.
func (h *agentHub) virtualClick(ctx context.Context, view, ref string, human bool) (bool, error) {
	raw, err := h.eval(ctx, view, "resolve", map[string]any{"ref": ref, "arm": true})
	if err != nil {
		return false, err
	}
	var at resolved
	if err := json.Unmarshal(raw, &at); err != nil {
		return false, err
	}
	if at.Disabled {
		return false, fmt.Errorf("@%s 是禁用状态，点不了", strings.TrimPrefix(ref, "@"))
	}
	if !at.Hit {
		return false, nil
	}
	payload, _ := json.Marshal(map[string]any{"x": at.X, "y": at.Y, "human": human})
	if _, err := h.nativeCall(ctx, view, "click", string(payload)); err != nil {
		return false, nil
	}
	raw, err = h.eval(ctx, view, "clicked", map[string]any{})
	if err != nil {
		return false, nil
	}
	var seen struct {
		Down    bool `json:"down"`
		Clicked bool `json:"clicked"`
		Unknown bool `json:"unknown"`
	}
	_ = json.Unmarshal(raw, &seen)
	// Unknown: the page lost the arming (a new content world); the virtual
	// click was sent, and a script click on top could click twice.
	return seen.Down || seen.Clicked || seen.Unknown, nil
}

// click uses the virtual mouse, which pages see as a real user's click and
// which leaves the user's own cursor and focus alone; when the element is
// covered or the page did not see the click it falls back to a script click.
func (h *agentHub) click(ctx context.Context, session, view, ref string, asked bool) (any, error) {
	if ref == "" {
		return nil, errors.New("click 需要 ref")
	}
	before, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	human := h.careful(session, view, before, asked)
	delivered, err := h.virtualClick(ctx, view, ref, human)
	if err != nil {
		return nil, err
	}
	method := inputMethod(human)
	if !delivered {
		method = "script"
		if _, err := h.eval(ctx, view, "click", map[string]any{"ref": ref}); err != nil {
			return nil, err
		}
	}
	s, err := h.settle(ctx, view, before.URL, 800*time.Millisecond)
	out := pageResult(s)
	out["method"] = method
	noteChooser(out, before, s)
	return out, err
}

// noteChooser tells the agent when its click opened a file chooser that the
// shell closed (nothing was set up to upload).
func noteChooser(out map[string]any, before, after browserState) {
	if after.ClosedChoosers > before.ClosedChoosers {
		out["note"] = "这一下打开了选文件的对话框（已关掉）：要上传文件，用 upload 动作带上 files"
	}
}

// fill replaces a field's text. Fast input writes it in one go through the
// page's editor (trusted input events, no key events); human input clicks
// the field and types it key by key through the virtual keyboard, then
// checks the field and falls back to fast input if the text did not land.
func (h *agentHub) fill(ctx context.Context, session, view, ref, value string, asked bool) (any, error) {
	before, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	fast := func(method string) (any, error) {
		var out map[string]any
		// Check what landed and write once more when it is not the text
		// (an editor that reformats or drops part of the first write).
		for try := 0; try < 2; try++ {
			raw, err := h.eval(ctx, view, "fill", map[string]any{"ref": ref, "value": value})
			if err != nil {
				return nil, err
			}
			out = nil
			if err := json.Unmarshal(raw, &out); err != nil {
				return nil, err
			}
			if ok, _ := out["ok"].(bool); ok {
				break
			}
		}
		out["method"] = method
		return out, nil
	}
	// A person types a short field (an account, a search, a code) and pastes
	// a long text. Typed key by key, a "#" or "@" opens the site's topic /
	// mention picker, which then takes the following keys (Qiao's report:
	// 「#AI工具」 came out as 「#A玩家I」): such text goes in at once too.
	if strings.ContainsAny(value, "#@＃＠") {
		out, err := fast("fast")
		if m, ok := out.(map[string]any); ok {
			m["note"] = "内容里有 # 或 @，逐字输入会被网站的话题 / 提及候选抢字，这次一次写入；要加话题，写完再点候选词"
		}
		return out, err
	}
	if utf8.RuneCountInString(value) > typedLimit {
		return fast("fast")
	}
	careful := h.careful(session, view, before, asked)
	if _, err := h.virtualClick(ctx, view, ref, careful); err != nil {
		return nil, err
	}
	if _, err := h.eval(ctx, view, "prepareType", map[string]any{"ref": ref}); err != nil {
		return nil, err
	}
	h.focusPage(view, true)
	defer h.focusPage(view, false)
	payload, _ := json.Marshal(map[string]any{"text": value, "human": careful})
	if _, err := h.nativeCall(ctx, view, "type", string(payload)); err == nil {
		raw, err := h.eval(ctx, view, "matches", map[string]any{"ref": ref, "value": value})
		var m struct {
			Match bool `json:"match"`
		}
		if err == nil && json.Unmarshal(raw, &m) == nil && m.Match {
			return map[string]any{"ok": true, "method": inputMethod(careful)}, nil
		}
	}
	return fast("script")
}

// typedLimit: longer text is written at once (pasted), shorter typed.
const typedLimit = 40

// scroll moves the page with the virtual mouse's wheel (wheel events, as a
// hand on a trackpad makes), or brings a ref into view.
func (h *agentHub) scroll(ctx context.Context, view string, a agentArgs) (any, error) {
	if a.Ref != "" || a.Direction == "top" || a.Direction == "bottom" {
		return h.eval(ctx, view, "scroll", map[string]any{"ref": a.Ref, "direction": a.Direction, "amount": a.Amount})
	}
	dy := a.Amount
	if a.Direction == "up" {
		dy = -dy
	}
	payload, _ := json.Marshal(map[string]any{"dy": dy, "up": a.Direction == "up"})
	if _, err := h.nativeCall(ctx, view, "wheel", string(payload)); err != nil {
		return h.eval(ctx, view, "scroll", map[string]any{"direction": a.Direction, "amount": a.Amount})
	}
	raw, err := h.eval(ctx, view, "scrollInfo", map[string]any{})
	if err != nil {
		return nil, err
	}
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	out["method"] = "native"
	return out, nil
}

const (
	maxUploadFiles = 20
	maxUploadBytes = 200 << 20
)

// upload hands local files to the page: they are set up for the next file
// chooser, then the target (the upload button or area, or a file input) is
// clicked; when the page opens its chooser the shell answers it with the
// files instead of showing the dialog.
func (h *agentHub) upload(ctx context.Context, session, view string, a agentArgs) (any, error) {
	if len(a.Files) == 0 || len(a.Files) > maxUploadFiles {
		return nil, fmt.Errorf("upload 要带 files（1 到 %d 个本地文件的绝对路径）", maxUploadFiles)
	}
	for _, f := range a.Files {
		info, err := os.Stat(f)
		if err != nil || !filepath.IsAbs(f) {
			return nil, fmt.Errorf("找不到文件 %s", f)
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("%s 不是普通文件", f)
		}
		if info.Size() > maxUploadBytes {
			return nil, fmt.Errorf("%s 太大（超过 200MB）", f)
		}
	}
	target := a
	target.Files = nil
	target.Confirmed = true
	if a.Ref != "" {
		// A file input is usually hidden behind a button or a drop area:
		// click what the user would click.
		if raw, err := h.eval(ctx, view, "fileTrigger", map[string]any{"ref": a.Ref}); err == nil {
			var t struct {
				Ref string `json:"ref"`
			}
			if json.Unmarshal(raw, &t) == nil && t.Ref != "" {
				target.Ref = t.Ref
			}
		}
	}
	if target.Ref == "" && target.Text == "" && (target.X == nil || target.Y == nil) {
		return nil, errors.New("upload 要指明点哪里打开选文件：ref（上传按钮、上传区域或 file 输入框）、text 或 x/y")
	}
	// What the page says before the click: when no chooser opens, what showed up since tells why.
	notesBefore := h.notes(ctx, view)
	payload, _ := json.Marshal(map[string]any{"paths": a.Files})
	if _, err := h.nativeCall(ctx, view, "files", string(payload)); err != nil {
		return nil, err
	}
	clear := func() { _, _ = h.nativeCall(context.Background(), view, "files", `{"paths":[]}`) }
	if _, err := h.clickAny(ctx, session, view, target); err != nil {
		clear()
		return nil, err
	}
	deadline := time.Now().Add(4 * time.Second)
	for {
		s, err := h.state(ctx, view)
		if err != nil {
			clear()
			return nil, err
		}
		if s.PendingFiles == 0 {
			if _, err := h.settle(ctx, view, s.URL, 500*time.Millisecond); err != nil {
				return nil, err
			}
			return map[string]any{"ok": true, "files": len(a.Files)}, nil
		}
		if time.Now().After(deadline) {
			clear()
			return nil, errors.New(uploadMissText(notesBefore, h.notes(ctx, view)))
		}
		if err := sleepCtx(ctx, 150*time.Millisecond); err != nil {
			clear()
			return nil, err
		}
	}
}

// crossFrameMark starts observe's line for a cross-origin frame (browser_agent.js crossFrame).
const crossFrameMark = "iframe (跨域"

// pageNote is one short line of visible text (browser_agent.js notes); Alert when it reads as a
// hint or an error.
type pageNote struct {
	Text  string `json:"text"`
	Alert bool   `json:"alert"`
}

// notes reads the page's short visible lines; nil when the page cannot say.
func (h *agentHub) notes(ctx context.Context, view string) []pageNote {
	raw, err := h.eval(ctx, view, "notes", map[string]any{})
	if err != nil {
		return nil
	}
	var out []pageNote
	if json.Unmarshal(raw, &out) != nil {
		return nil
	}
	return out
}

// uploadMissText is upload's error when the click opened no file chooser. Pages often refuse until
// something else is picked first and say so next to the box (2026-12-06 AGC: 「请先选择使用场景」 —
// the Bot took it for an iframe it could not reach and spent 15 minutes on scripts and APIs): the
// lines that showed up since the click, hints first; with none new, the hints already there.
func uploadMissText(before, after []pageNote) string {
	had := map[string]bool{}
	for _, n := range before {
		had[n.Text] = true
	}
	var fresh, hints []string
	for _, n := range after {
		switch {
		case !had[n.Text] && n.Alert:
			fresh = append([]string{n.Text}, fresh...)
		case !had[n.Text]:
			fresh = append(fresh, n.Text)
		case n.Alert:
			hints = append(hints, n.Text)
		}
	}
	quote := func(lines []string) string {
		if len(lines) > 3 {
			lines = lines[:3]
		}
		return "「" + strings.Join(lines, "」「") + "」"
	}
	const base = "点了，但页面没有打开选文件"
	switch {
	case len(fresh) > 0:
		return base + "。点完页面上出现了：" + quote(fresh) + "。先照这个做（常见是前面有必选项没选、按钮还是灰的），再 upload；不相关的话换一个目标（页面上的「上传」按钮或上传区域）"
	case len(hints) > 0:
		return base + "。页面上的提示：" + quote(hints) + "。先看是不是要先照它做，再 upload；不相关的话换一个目标（页面上的「上传」按钮或上传区域）"
	}
	return base + "：先 browser_tab_screenshot 看看是不是有必选项没选、按钮是灰的，再换一个目标试（页面上的「上传」按钮或上传区域）"
}

var nativeKeys = map[string]bool{
	"Enter": true, "Tab": true, "Escape": true, "Backspace": true, "Delete": true, "Space": true,
	"ArrowUp": true, "ArrowDown": true, "ArrowLeft": true, "ArrowRight": true,
	"PageUp": true, "PageDown": true, "Home": true, "End": true,
}

func (h *agentHub) press(ctx context.Context, view, ref, key string) (any, error) {
	if key == "" {
		return nil, errors.New("press 需要 key（如 Enter、Tab、Escape、ArrowDown）")
	}
	before, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	if ref != "" {
		if _, err := h.eval(ctx, view, "focus", map[string]any{"ref": ref}); err != nil {
			return nil, err
		}
	}
	method := "script"
	if nativeKeys[key] {
		h.focusPage(view, true)
		defer h.focusPage(view, false)
		payload, _ := json.Marshal(map[string]string{"key": key})
		if _, err := h.nativeCall(ctx, view, "key", string(payload)); err == nil {
			method = "native"
		}
	}
	if method == "script" {
		if _, err := h.eval(ctx, view, "press", map[string]any{"key": key}); err != nil {
			return nil, err
		}
	}
	s, err := h.settle(ctx, view, before.URL, 800*time.Millisecond)
	out := pageResult(s)
	out["method"] = method
	return out, err
}

func (h *agentHub) wait(ctx context.Context, view string, a agentArgs) (any, error) {
	s, err := h.waitLoad(ctx, view)
	if err != nil {
		return nil, err
	}
	if a.Text == "" {
		// timeoutMs alone is a pause, for pages that load more after a
		// scroll or a click without a text to wait for.
		if a.TimeoutMs > 0 {
			select {
			case <-time.After(time.Duration(min(a.TimeoutMs, 10000)) * time.Millisecond):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			if s2, err := h.state(ctx, view); err == nil {
				s = s2
			}
		}
		return pageResult(s), nil
	}
	timeout := a.TimeoutMs
	if timeout <= 0 {
		timeout = 10000
	}
	return h.eval(ctx, view, "waitText", map[string]any{"text": a.Text, "gone": a.Gone, "timeoutMs": timeout})
}

// screenshot saves the visible page as a JPEG with every on-screen target
// boxed and labelled with its ref, so a model that looks at it can act by
// ref instead of guessing coordinates; it says how image pixels map to the
// viewport's CSS pixels for when it does click by point.
func (h *agentHub) screenshot(ctx context.Context, session, view string) (any, error) {
	marks := json.RawMessage("[]")
	if raw, err := h.eval(ctx, view, "marks", map[string]any{}); err == nil {
		marks = raw
	}
	payload, _ := json.Marshal(map[string]any{"marks": marks})
	raw, err := h.nativeCall(ctx, view, "snapshot", string(payload))
	if err != nil {
		return nil, err
	}
	var shot struct {
		Data      string  `json:"data"`
		Width     int     `json:"width"`
		Height    int     `json:"height"`
		ViewWidth float64 `json:"viewWidth"`
		Marked    int     `json:"marked"`
	}
	if err := json.Unmarshal(raw, &shot); err != nil {
		return nil, err
	}
	data, err := base64.StdEncoding.DecodeString(shot.Data)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(h.tmpDir, 0o700); err != nil {
		return nil, err
	}
	name := fmt.Sprintf("%s-%d.jpg", safeName(session), time.Now().UnixMilli())
	path := filepath.Join(h.tmpDir, name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return nil, err
	}
	out := map[string]any{"path": path, "width": shot.Width, "height": shot.Height, "marked": shot.Marked}
	if shot.ViewWidth > 0 {
		out["scale"] = float64(shot.Width) / shot.ViewWidth
	}
	return out, nil
}

func safeName(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' {
			b.WriteRune(r)
		}
		if b.Len() >= 64 {
			break
		}
	}
	return b.String()
}

// run executes steps in order, stops at the first failure, and reads the page
// at the end so one call covers a whole form.
func (h *agentHub) run(ctx context.Context, session string, a agentArgs) (any, error) {
	if len(a.Steps) == 0 {
		return nil, errors.New("steps 不能为空")
	}
	if len(a.Steps) > agentMaxRunSteps {
		return nil, fmt.Errorf("一次最多 %d 步", agentMaxRunSteps)
	}
	results := make([]map[string]any, 0, len(a.Steps))
	failed := false
	for i, step := range a.Steps {
		if step.Op == "run" {
			return nil, errors.New("steps 里不能再套 run")
		}
		// Whether nobody can be asked is the run's, not each step's.
		step.Unattended = a.Unattended
		value, err := h.call(ctx, session, step.Op, step.agentArgs)
		r := map[string]any{"step": i + 1, "op": step.Op}
		if m, ok := value.(map[string]any); ok && m["confirm"] != nil && err == nil {
			label := ""
			if c, ok := m["confirm"].(map[string]any); ok {
				label, _ = c["label"].(string)
			}
			err = fmt.Errorf("这一步要点「%s」，属于发布类操作，要用户确认：用 browser_tab_act 单独做这一步", label)
		}
		if err != nil {
			r["error"] = err.Error()
			results = append(results, r)
			failed = true
			break
		}
		if step.Op != "observe" && step.Op != "open" {
			r["result"] = value
		}
		results = append(results, r)
	}
	out := map[string]any{"steps": results}
	if failed {
		out["stopped"] = "第 " + fmt.Sprint(len(results)) + " 步失败，后面的步骤没有执行"
	}
	if view, err := h.viewFor(session); err == nil {
		if page, err := h.observe(ctx, view, a.MaxChars); err == nil {
			out["page"] = page
		}
	}
	return out, nil
}

// ── loopback endpoint ──────────────────────────────────────────────────

type agentHTTPRequest struct {
	Session string `json:"session"`
	// Key: 页面按什么认。Bot 的会话给 "bot:<botId>"（dsh-qiao-browser 的 tools.js、
	// qiao-bot 的 browser-remote.js / browser-credential.js），同一个 Bot 的私聊和群里
	// 座位共用一个页面；空就是 Session 本身（Agent 模式，一个会话一个页面）。
	Key string `json:"key"`
	// Place: Session 在哪儿（"私聊"、"群「…」"），别的会话等它时报给那边。
	Place string    `json:"place"`
	Op    string    `json:"op"`
	Args  agentArgs `json:"args"`
	// Remote: the arguments of a remote-* op (browser_remote.go).
	Remote remoteArgs `json:"remote"`
	// Credential: the arguments of a credential-* op (browser_credentials.go).
	Credential credentialArgs `json:"credential"`
}

func (h *agentHub) handler(token string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply := func(status int, v any) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(v)
		}
		if r.Method != http.MethodPost || r.URL.Path != "/browser" {
			reply(http.StatusNotFound, map[string]any{"ok": false, "error": "not found"})
			return
		}
		got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
			reply(http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
			return
		}
		var req agentHTTPRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
			reply(http.StatusBadRequest, map[string]any{"ok": false, "error": "bad request"})
			return
		}
		if req.Op == "ping" {
			// dsh-qiao-browser asks this before every tool call: an answer
			// at all means the shell is alive (tools.js fails fast if not).
			reply(http.StatusOK, map[string]any{"ok": true, "value": map[string]any{"pong": true}})
			return
		}
		if !browserIDPattern.MatchString(req.Session) {
			reply(http.StatusBadRequest, map[string]any{"ok": false, "error": "这个工具要在会话里调用"})
			return
		}
		page := req.Session
		if req.Key != "" {
			if !browserIDPattern.MatchString(req.Key) {
				reply(http.StatusBadRequest, map[string]any{"ok": false, "error": "bad request"})
				return
			}
			page = req.Key
		}
		ctx, cancel := context.WithTimeout(r.Context(), agentCallTimeout)
		defer cancel()
		var value any
		var err error
		if strings.HasPrefix(req.Op, remoteOpPrefix) {
			// 手机、另一台电脑上的用户在操作（§27），不是哪个会话：不排队。
			value, err = h.remote(ctx, page, strings.TrimPrefix(req.Op, remoteOpPrefix), req.Remote)
		} else if strings.HasPrefix(req.Op, credentialOpPrefix) {
			op := strings.TrimPrefix(req.Op, credentialOpPrefix)
			if op == "fill" && page != req.Session {
				// 共用的页面（Bot）：填卡片时也占着页面，免得同一个 Bot 的另一个会话在核对网站
				// 和打字之间把页面带走。
				var release func()
				release, err = h.hold(ctx, page, req.Session, req.Place)
				if err == nil {
					value, err = func() (any, error) {
						defer release()
						return h.credential(ctx, page, op, req.Credential)
					}()
				}
			} else {
				value, err = h.credential(ctx, page, op, req.Credential)
			}
		} else if page != req.Session {
			// 共用的页面（Bot）：同一时刻只让一个会话操作，别的会话等它空下来。
			var release func()
			release, err = h.hold(ctx, page, req.Session, req.Place)
			if err == nil {
				value, err = func() (any, error) {
					defer release()
					return h.call(withHolder(ctx, req.Session), page, req.Op, req.Args)
				}()
			}
		} else {
			value, err = h.call(ctx, req.Session, req.Op, req.Args)
		}
		if err != nil {
			reply(http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		reply(http.StatusOK, map[string]any{"ok": true, "value": value})
	})
}

// ── 共用页面的轮流 ─────────────────────────────────────────────────────

// pageHolder: 共用页面现在归哪个会话用。一个 Bot 的私聊（每一段）和它在各个群里的
// 座位共用一个页面（页面键 "bot:<botId>"），两个会话同时操作会互相打乱：一个会话
// 有操作在跑（busy），或上一个操作结束还不到 idleAfter（模型在两步之间想下一步），
// 页面就还是它的，别的会话等着。
type pageHolder struct {
	session string
	place   string
	busy    int
	last    time.Time
	// changed 在每次放手时关掉、换一个新的：等着的会话醒来再看一眼。
	changed chan struct{}
}

type holderKey struct{}

// withHolder 记下这次操作是哪个会话发的（页面键之外）：被接管拒掉时，交还后告诉的是它。
func withHolder(ctx context.Context, session string) context.Context {
	return context.WithValue(ctx, holderKey{}, session)
}

func holderOf(ctx context.Context) string {
	s, _ := ctx.Value(holderKey{}).(string)
	return s
}

// hold 让 session 拿到页面 key：没人用、本来就是它在用、或上一个会话已经歇了
// idleAfter，马上拿到；否则等，最多 holdWait（用户中止这一轮时 ctx 取消，跟着停）。
// 拿到后返回的 release 在操作结束时调用一次。
func (h *agentHub) hold(ctx context.Context, key, session, place string) (func(), error) {
	wait := h.holdWait
	if wait <= 0 {
		wait = agentHoldWait
	}
	deadline := time.Now().Add(wait)
	for {
		h.mu.Lock()
		if h.holders == nil {
			h.holders = map[string]*pageHolder{}
		}
		p := h.holders[key]
		now := time.Now()
		if p == nil || p.session == session || (p.busy == 0 && now.Sub(p.last) >= h.idleAfter) {
			if p == nil {
				p = &pageHolder{changed: make(chan struct{})}
				h.holders[key] = p
			}
			if p.session != session {
				p.session, p.place = session, ""
			}
			if place != "" {
				p.place = place
			}
			p.busy++
			h.mu.Unlock()
			var once sync.Once
			return func() {
				once.Do(func() {
					h.mu.Lock()
					p.busy--
					p.last = time.Now()
					close(p.changed)
					p.changed = make(chan struct{})
					h.mu.Unlock()
				})
			}, nil
		}
		changed, where := p.changed, p.place
		next := time.Until(deadline)
		if p.busy == 0 {
			if idle := h.idleAfter - now.Sub(p.last); idle < next {
				next = idle
			}
		}
		h.mu.Unlock()
		if time.Until(deadline) <= 0 {
			return nil, holdBusyError(where, wait)
		}
		timer := time.NewTimer(next)
		select {
		case <-changed:
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		}
		timer.Stop()
	}
}

func holdBusyError(place string, waited time.Duration) error {
	where := "另一个对话里"
	if place != "" {
		where = "另一个对话（" + place + "）里"
	}
	return fmt.Errorf("你正在%s用浏览器：一个 Bot 只有一个浏览器页面，同一时刻只能在一个对话里用，等了 %d 秒那边还没用完。先别再调 browser_tab_*：做别的事，或在回复里说明在等，过一会儿再试", where, int(waited.Seconds()))
}
