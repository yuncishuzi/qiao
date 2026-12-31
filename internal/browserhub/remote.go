package browserhub

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

// A Bot's browser worked from afar (Bot spec §27): a paired phone or computer
// sees the page as JPEG frames and sends taps, scrolls and text back, for the
// login, captcha or payment a Bot handed over. qiao-bot's browser-remote
// endpoint takes the device's request off the Noise channel and POSTs it here
// as op "remote-<op>" with the arguments in "remote".
//
// These ops are the device's hand, not the agent's: no guard (they work while
// the tab is taken over, which is the point), no glow, no pacing. Only the
// ops below exist: no script, no DOM, no new tabs.

const remoteOpPrefix = "remote-"

type remoteArgs struct {
	// Device (hold): the name the computer shows for who is working the tab.
	Device string `json:"device,omitempty"`
	// X/Y (tap), From/To (drag): viewport CSS pixels from its top-left.
	X          *float64    `json:"x,omitempty"`
	Y          *float64    `json:"y,omitempty"`
	From       *agentPoint `json:"from,omitempty"`
	To         *agentPoint `json:"to,omitempty"`
	DurationMs int         `json:"durationMs,omitempty"`
	// Dy (scroll): CSS pixels, positive scrolls down; Dx sideways, positive
	// scrolls right.
	Dy   float64 `json:"dy,omitempty"`
	Dx   float64 `json:"dx,omitempty"`
	Text string  `json:"text,omitempty"`
	Key  string  `json:"key,omitempty"`
	// Phase (pointer): down, move or up, at X/Y.
	Phase string `json:"phase,omitempty"`
	// Action (nav): back, forward or reload.
	Action string `json:"action,omitempty"`
	// MaxWidth / Quality (frame): the JPEG's largest width in pixels and its
	// quality (0–1); After the hash of the frame the device has.
	MaxWidth int     `json:"maxWidth,omitempty"`
	Quality  float64 `json:"quality,omitempty"`
	After    string  `json:"after,omitempty"`
	// Paths (files): the files on this computer the device picked for the
	// page's waiting chooser; none cancels it.
	Paths []string `json:"paths,omitempty"`
	// W/H (size): the page's size in CSS pixels as the device shows it (its
	// bubble's picture area), for the page to lay out at while it holds the
	// tab.
	W float64 `json:"w,omitempty"`
	H float64 `json:"h,omitempty"`
	// Zoom (zoom): the page's zoom at the device's size, remoteZoomMin–1
	// (pinched out on the phone to see more of a wide page; user 12-11).
	Zoom float64 `json:"zoom,omitempty"`
}

const remoteZoomMin = 0.4

const (
	remoteFrameWidth   = 720
	remoteFrameMax     = 1600
	remoteFrameQuality = 0.6
	remoteTextMax      = 4000
	remoteFilesMax     = 50
)

var (
	errRemoteNoTab     = errors.New("remote/no-tab：Bot 的浏览器已经关了")
	errRemoteNotHeld   = errors.New("remote/not-held：先接管这个浏览器再操作")
	errRemoteTaken     = errors.New("remote/taken-back：电脑上收回了这个浏览器")
	errRemoteNoChooser = errors.New("remote/no-chooser：网页现在没有在要文件")
)

// remote runs one remote op on session's tab.
func (h *agentHub) remote(ctx context.Context, session, op string, a remoteArgs) (any, error) {
	view, err := h.remoteViewFor(session)
	if err != nil {
		return nil, errRemoteNoTab
	}
	native := h.nativeImpl()
	win := h.window()
	if native == nil || win == nil {
		return nil, errNoPage
	}
	switch op {
	case "hold":
		device := []rune(a.Device)
		if len(device) > 60 {
			device = device[:60]
		}
		native.Command(win, browserRequest{Op: browserOpRemoteHold, ID: view, Name: string(device)})
		s, err := h.waitRemote(ctx, view)
		if err != nil {
			return nil, err
		}
		if s.Remote != "" {
			h.leaseRemoteHold(view)
		}
		return map[string]any{"state": s}, nil
	case "frame":
		s, err := h.state(ctx, view)
		if err != nil {
			return nil, err
		}
		h.remoteSizeSeen(view, s)
		return h.remoteFrame(ctx, view, s, a)
	case "state":
		s, err := h.state(ctx, view)
		if err != nil {
			return nil, err
		}
		h.remoteSizeSeen(view, s)
		return map[string]any{"state": s}, nil
	}
	s, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	h.remoteSizeSeen(view, s)
	// The device's size goes with it being open at all, held or only
	// watched (user 12-11: once the phone is there, its size wins).
	switch op {
	case "size":
		w, ht := math.Round(a.W), math.Round(a.H)
		if !(w >= remoteSizeMinW && w <= remoteSizeMax && ht >= remoteSizeMinH && ht <= remoteSizeMax) {
			return nil, fmt.Errorf("size 需要 w %v–%v、h %v–%v", remoteSizeMinW, remoteSizeMax, remoteSizeMinH, remoteSizeMax)
		}
		device := []rune(a.Device)
		if len(device) > 60 {
			device = device[:60]
		}
		native.Command(win, browserRequest{Op: browserOpRemoteSize, ID: view, W: w, H: ht, Name: string(device)})
		h.leaseRemoteSize(view)
		return h.remoteAfter(ctx, view)
	case "unsize":
		h.endRemoteSize(view)
		return h.remoteAfter(ctx, view)
	case "zoom":
		if !(a.Zoom >= remoteZoomMin && a.Zoom <= 1) {
			return nil, fmt.Errorf("zoom 需要 %v–1", remoteZoomMin)
		}
		h.mu.Lock()
		_, sized := h.remoteSized[view]
		h.mu.Unlock()
		if !sized {
			return nil, errors.New("remote/not-sized：先报尺寸再缩放")
		}
		native.Command(win, browserRequest{Op: browserOpRemoteZoom, ID: view, W: a.Zoom})
		return h.remoteAfter(ctx, view)
	}
	if !s.TakenOver {
		return nil, errRemoteNotHeld
	}
	if s.Remote == "" {
		return nil, errRemoteTaken
	}
	switch op {
	case "tap":
		if a.X == nil || a.Y == nil {
			return nil, errors.New("tap 需要 x、y")
		}
		payload, _ := json.Marshal(map[string]any{"x": *a.X, "y": *a.Y, "human": false})
		if _, err = h.nativeCall(ctx, view, "click", string(payload)); err != nil {
			return nil, err
		}
		// Whether the tap left a text field focused: the device raises its
		// keyboard (or puts it away) by it. Pages often focus on a click
		// handler a moment later, so give them that moment.
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(remoteTapSettle):
		}
		if s, err = h.state(ctx, view); err != nil {
			return nil, err
		}
		return map[string]any{"state": s, "editing": h.pageEditing(ctx, view, s)}, nil
	case "drag":
		if a.From == nil || a.To == nil || a.From.X == nil || a.From.Y == nil || a.To.X == nil || a.To.Y == nil {
			return nil, errors.New("drag 需要 from、to 的 x、y")
		}
		ms := min(max(a.DurationMs, 150), 5000)
		payload, _ := json.Marshal(map[string]any{
			"from":  map[string]float64{"x": *a.From.X, "y": *a.From.Y},
			"to":    map[string]float64{"x": *a.To.X, "y": *a.To.Y},
			"steps": dragSteps(dist(*a.From.X, *a.From.Y, *a.To.X, *a.To.Y)), "durationMs": ms, "human": false,
		})
		_, err = h.nativeCall(ctx, view, "drag", string(payload))
	case "pointer":
		if a.X == nil || a.Y == nil || (a.Phase != "down" && a.Phase != "move" && a.Phase != "up") {
			return nil, errors.New("pointer 需要 phase（down / move / up）和 x、y")
		}
		payload, _ := json.Marshal(map[string]any{"phase": a.Phase, "x": *a.X, "y": *a.Y})
		_, err = h.nativeCall(ctx, view, "pointer", string(payload))
		if err == nil && a.Phase == "move" {
			// Moves come fast: answer without reading the state back.
			return map[string]any{}, nil
		}
	case "scroll":
		if a.Dx != 0 {
			// Sideways: the page scrolls itself (the wheel only goes up and down).
			dx := min(max(a.Dx, -4000), 4000)
			_, err = h.eval(ctx, view, "scroll", map[string]any{"direction": map[bool]string{true: "left", false: "right"}[dx < 0], "amount": math.Abs(dx)})
			if err != nil || a.Dy == 0 {
				break
			}
		}
		dy := min(max(a.Dy, -4000), 4000)
		payload, _ := json.Marshal(map[string]any{"dy": dy, "up": dy < 0})
		if _, err = h.nativeCall(ctx, view, "wheel", string(payload)); err != nil {
			_, err = h.eval(ctx, view, "scroll", map[string]any{"direction": map[bool]string{true: "up", false: "down"}[dy < 0], "amount": math.Abs(dy)})
		}
	case "text":
		text := a.Text
		if text == "" {
			return nil, errors.New("text 是空的")
		}
		if len([]rune(text)) > remoteTextMax {
			return nil, fmt.Errorf("一次最多 %d 个字", remoteTextMax)
		}
		// Committed in one go, as the device's input method committed it.
		h.focusPage(view, true)
		payload, _ := json.Marshal(map[string]any{"text": text, "whole": true})
		_, err = h.nativeCall(ctx, view, "type", string(payload))
		h.focusPage(view, false)
	case "key":
		if !nativeKeys[a.Key] {
			return nil, fmt.Errorf("不支持的按键 %q", a.Key)
		}
		h.focusPage(view, true)
		payload, _ := json.Marshal(map[string]string{"key": a.Key})
		if _, err = h.nativeCall(ctx, view, "key", string(payload)); err != nil {
			_, err = h.eval(ctx, view, "press", map[string]any{"key": a.Key})
		}
		h.focusPage(view, false)
	case "nav":
		switch a.Action {
		case "back", "forward", "reload":
			native.Command(win, browserRequest{Op: a.Action, ID: view})
		default:
			return nil, fmt.Errorf("不认识的 nav %q", a.Action)
		}
	case "files":
		if s.Chooser == nil {
			return nil, errRemoteNoChooser
		}
		paths, perr := remoteChooserPaths(a.Paths, *s.Chooser)
		if perr != nil {
			return nil, perr
		}
		payload, _ := json.Marshal(map[string]any{"paths": paths})
		_, err = h.nativeCall(ctx, view, "chooser", string(payload))
	case "release":
		// Handed back from afar: whether the agent had stopped for it (an
		// action refused meanwhile) goes back with the answer, and qiao-bot
		// tells that Bot itself (browser-remote.js). Not through the harness
		// page (handedBack's __qiaoBrowserResume), which tells it only while
		// the Bot page is on screen at the computer. The page goes back to
		// its own size first.
		h.endRemoteHold(view)
		h.endRemoteSize(view)
		native.Command(win, browserRequest{Op: browserOpHandBack, ID: view})
		h.mu.Lock()
		waiter := h.awaiting[view]
		delete(h.awaiting, view)
		h.mu.Unlock()
		s, err := h.state(ctx, view)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"state": s, "waited": waiter != ""}
		if waiter != "" {
			// 等着的是哪个会话（Bot 共用页面时可能是它在群里的座位）：qiao-bot 告诉的是它。
			out["session"] = waiter
		}
		return out, nil
	default:
		return nil, fmt.Errorf("不认识的远程操作 %q", op)
	}
	if err != nil {
		return nil, err
	}
	s, err = h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	return map[string]any{"state": s}, nil
}

// remoteAfter answers a size op with the tab's state now.
func (h *agentHub) remoteAfter(ctx context.Context, view string) (any, error) {
	s, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	return map[string]any{"state": s}, nil
}

// remoteChooserPaths checks the device's pick for a waiting chooser: full
// paths to files that are there (folders only when the chooser takes them),
// one unless it takes several. None is a cancel.
func remoteChooserPaths(paths []string, c browserChooser) ([]string, error) {
	if len(paths) > remoteFilesMax {
		return nil, fmt.Errorf("一次最多选 %d 个文件", remoteFilesMax)
	}
	if len(paths) > 1 && !c.Multiple {
		return nil, errors.New("网页只要一个文件")
	}
	out := make([]string, 0, len(paths))
	for _, p := range paths {
		if !filepath.IsAbs(p) {
			return nil, fmt.Errorf("不是完整路径：%s", p)
		}
		info, err := os.Stat(p)
		if err != nil {
			return nil, fmt.Errorf("电脑上找不到 %s", p)
		}
		if info.IsDir() && !c.Directories {
			return nil, fmt.Errorf("%s 是文件夹，网页要的是文件", filepath.Base(p))
		}
		out = append(out, filepath.Clean(p))
	}
	return out, nil
}

// waitRemote waits (briefly) for a hold to show in the tab's state.
func (h *agentHub) waitRemote(ctx context.Context, view string) (browserState, error) {
	deadline := time.Now().Add(2 * time.Second)
	for {
		s, err := h.state(ctx, view)
		if err != nil || s.Remote != "" || time.Now().After(deadline) {
			return s, err
		}
		if err := sleepCtx(ctx, 50*time.Millisecond); err != nil {
			return s, err
		}
	}
}

// remoteFrame snapshots the page and scales the JPEG down for the trip. A
// frame equal to the device's (After) comes back without the picture.
func (h *agentHub) remoteFrame(ctx context.Context, view string, s browserState, a remoteArgs) (any, error) {
	// sharp: at least 2× (a 1× parked page looked blurred on a 3× phone, user 12-11).
	raw, err := h.nativeCall(ctx, view, "snapshot", `{"marks":[],"sharp":true}`)
	if err != nil {
		return nil, err
	}
	var shot struct {
		Data      string  `json:"data"`
		Width     int     `json:"width"`
		Height    int     `json:"height"`
		ViewWidth float64 `json:"viewWidth"`
	}
	if err := json.Unmarshal(raw, &shot); err != nil || shot.Data == "" {
		return nil, errors.New("截图失败")
	}
	sum := sha256.Sum256([]byte(shot.Data))
	hash := hex.EncodeToString(sum[:8])
	viewHeight := 0.0
	if shot.Width > 0 {
		viewHeight = float64(shot.Height) * shot.ViewWidth / float64(shot.Width)
	}
	out := map[string]any{"hash": hash, "viewWidth": shot.ViewWidth, "viewHeight": viewHeight, "state": s}
	if a.After != "" && a.After == hash {
		out["same"] = true
		// The shell keeps the focus at no cost: say it on an unchanged picture too.
		if s.Editing != nil {
			out["editing"] = *s.Editing
		}
		return out, nil
	}
	// Whether a text field has the focus: the device puts its keyboard away when
	// the page's focus leaves one, and marks its keyboard button when it is down.
	out["editing"] = h.pageEditing(ctx, view, s)
	maxWidth := a.MaxWidth
	if maxWidth <= 0 {
		maxWidth = remoteFrameWidth
	}
	maxWidth = min(max(maxWidth, 240), remoteFrameMax)
	quality := a.Quality
	if quality <= 0 || quality > 1 {
		quality = remoteFrameQuality
	}
	data, w, ht, err := scaleJPEG(shot.Data, maxWidth, quality)
	if err != nil {
		return nil, err
	}
	out["data"] = data
	out["width"] = w
	out["height"] = ht
	return out, nil
}

// scaleJPEG decodes a base64 JPEG, shrinks it to at most maxWidth pixels
// wide (box filter; never enlarges) and encodes it again at quality (0–1).
func scaleJPEG(b64 string, maxWidth int, quality float64) (string, int, int, error) {
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return "", 0, 0, fmt.Errorf("截图解不开: %v", err)
	}
	src, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		return "", 0, 0, fmt.Errorf("截图解不开: %v", err)
	}
	img := shrink(src, maxWidth)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: int(quality*100 + 0.5)}); err != nil {
		return "", 0, 0, err
	}
	b := img.Bounds()
	return base64.StdEncoding.EncodeToString(buf.Bytes()), b.Dx(), b.Dy(), nil
}

// shrink averages src down to maxWidth pixels wide, keeping its aspect.
// The source goes to RGBA first (image/draw has a fast path from JPEG's
// YCbCr), and the averaging reads Pix directly.
func shrink(src image.Image, maxWidth int) image.Image {
	sb := src.Bounds()
	sw, sh := sb.Dx(), sb.Dy()
	if sw <= maxWidth || sw == 0 {
		return src
	}
	rgba, ok := src.(*image.RGBA)
	if !ok || rgba.Rect.Min != (image.Point{}) {
		rgba = image.NewRGBA(image.Rect(0, 0, sw, sh))
		draw.Draw(rgba, rgba.Rect, src, sb.Min, draw.Src)
	}
	dw := maxWidth
	dh := max(1, int(float64(sh)*float64(dw)/float64(sw)+0.5))
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < dh; y++ {
		y0 := y * sh / dh
		y1 := max(y0+1, (y+1)*sh/dh)
		for x := 0; x < dw; x++ {
			x0 := x * sw / dw
			x1 := max(x0+1, (x+1)*sw/dw)
			var r, g, b, n uint32
			for yy := y0; yy < y1; yy++ {
				row := rgba.Pix[yy*rgba.Stride:]
				for xx := x0; xx < x1; xx++ {
					r += uint32(row[xx*4])
					g += uint32(row[xx*4+1])
					b += uint32(row[xx*4+2])
					n++
				}
			}
			i := dst.PixOffset(x, y)
			dst.Pix[i] = uint8(r / n)
			dst.Pix[i+1] = uint8(g / n)
			dst.Pix[i+2] = uint8(b / n)
			dst.Pix[i+3] = 0xff
		}
	}
	return dst
}

func dist(x0, y0, x1, y1 float64) float64 {
	dx, dy := x1-x0, y1-y0
	return math.Hypot(dx, dy)
}

// remoteTapSettle is how long a tap waits before asking what has focus.
const remoteTapSettle = 120 * time.Millisecond

// Whether a text field in the page has the focus, for the device's keyboard (Bot spec §27): the
// device raises its keyboard when it does and puts it away when it stops. Until 2026-12-07 every new
// frame and every tap ran browser_agent.js `fields` (the whole agent script, every text field's box
// and style), which missed fields in cross-origin frames (Apple's sign-in: no keyboard, and the tap's
// "not editing" put it away). Now the macOS shell keeps it from a focus script in every frame
// (state.editing, no page call at all); without that (Windows: hearing the page would need the
// DevTools Runtime domain, which sites look for to spot automation) a small script asks the page,
// and the cross-origin frames only when the focus is inside one.

// focusProbe is the small script: whether the focused element is a text field, through same-origin
// frames and shadow roots, and whether the focus sits in a frame the script cannot read.
const focusProbe = `const noText = new Set(["button","submit","reset","checkbox","radio","file","image","range","color","hidden"]);
const editable = (el) => !!el && !el.disabled && !el.readOnly && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !noText.has((el.type || "text").toLowerCase())) || !!el.isContentEditable);
let el = document.activeElement;
for (;;) {
  if (el && (el.tagName === "IFRAME" || el.tagName === "FRAME")) {
    let inner = null;
    try { inner = el.contentDocument; } catch (e) {}
    if (!inner) { let src = ""; try { if (el.getAttribute("src")) src = new URL(el.getAttribute("src"), el.ownerDocument.baseURI).href; } catch (e) {} return { editing: false, crossFrame: true, src }; }
    el = inner.activeElement;
    continue;
  }
  if (el && el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
  break;
}
return { editing: editable(el), crossFrame: false, href: location.href, here: document.hasFocus() };`

type focusOut struct {
	Editing    bool `json:"editing"`
	CrossFrame bool `json:"crossFrame"`
	// Src: the cross-origin frame that has the focus (its element's address); Href: where a frame's
	// probe ran. Here: the document has the focus (false whenever the window is not key).
	Src  string `json:"src"`
	Href string `json:"href"`
	Here bool   `json:"here"`
}

// sameDoc: two addresses name the same document (origin and path; the frame may have moved on in its
// query or hash since its element's src).
func sameDoc(a, b string) bool {
	ua, ea := url.Parse(a)
	ub, eb := url.Parse(b)
	return ea == nil && eb == nil && ua.Host != "" && ua.Scheme == ub.Scheme && ua.Host == ub.Host && ua.Path == ub.Path
}

// pageEditing says whether a text field has the focus (see above).
func (h *agentHub) pageEditing(ctx context.Context, view string, s browserState) bool {
	if s.Editing != nil {
		return *s.Editing
	}
	probe := func(raw json.RawMessage, err error) focusOut {
		var out focusOut
		if err == nil {
			_ = json.Unmarshal(raw, &out)
		}
		return out
	}
	top := probe(h.nativeCall(ctx, view, "eval", focusProbe))
	if !top.CrossFrame {
		return top.Editing
	}
	// The frame the top page's focus is in, by its address; a frame the focus left keeps its field as
	// its activeElement, so the others do not count. The whole address first, then origin and path
	// (the frame may have moved on in its hash); a page can hold several frames of one address
	// (a payment form's card number, expiry and code), so only a single match settles it, and
	// several are judged among themselves. No match: judged among all frames. Judging: one frame
	// with a focused field is it, several are the one whose document has the focus.
	var all []focusOut
	for _, fr := range h.crossFrames(ctx, view) {
		payload, _ := json.Marshal(map[string]string{"frame": fr.ID, "body": focusProbe})
		all = append(all, probe(h.nativeCall(ctx, view, "evalFrame", string(payload))))
	}
	return frameEditing(top.Src, all)
}

// frameEditing picks the frame the focus is in out of their probes (see pageEditing).
func frameEditing(src string, all []focusOut) bool {
	pick := func(match func(focusOut) bool) []focusOut {
		var out []focusOut
		for _, f := range all {
			if match(f) {
				out = append(out, f)
			}
		}
		return out
	}
	set := all
	if src != "" {
		if exact := pick(func(f focusOut) bool { return f.Href == src }); len(exact) > 0 {
			set = exact
		} else if near := pick(func(f focusOut) bool { return sameDoc(src, f.Href) }); len(near) > 0 {
			set = near
		}
	}
	if len(set) == 1 {
		return set[0].Editing
	}
	editing, focused := 0, false
	for _, f := range set {
		if f.Editing {
			editing++
			focused = focused || f.Here
		}
	}
	return editing == 1 || (editing > 1 && focused)
}

// A held tab's page at the device's size (remote op size; Bot spec §27): the
// device's bubble shows the page as wide as the user dragged it, and the page
// lays out at that size instead of being scaled. Only while the device holds
// the tab: handing it back, the computer taking it back, or the device going
// quiet for remoteSizeIdle (closed, asleep, offline) puts the page back at
// its own size. The shells also put it back themselves when the hold ends at
// the computer (handBack, takeOverByUser).
const (
	remoteSizeMinW = 240.0
	remoteSizeMinH = 135.0
	remoteSizeMax  = 4000.0
	// remoteSizeIdle: the device pulls frames every few seconds at most
	// while it shows the page (RB_LINKS idle), so a minute without any op
	// means it is gone.
	remoteSizeIdle = time.Minute
)

// remoteSizeLease is one tab at a device's size: when the device last
// asked anything of it, and the timer that checks for quiet.
type remoteSizeLease struct {
	last  time.Time
	timer *time.Timer
}

func (h *agentHub) sizeIdle() time.Duration {
	if h.remoteSizeIdle > 0 {
		return h.remoteSizeIdle
	}
	return remoteSizeIdle
}

// leaseRemoteSize starts (or renews) view's time at the device's size.
func (h *agentHub) leaseRemoteSize(view string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.remoteSized == nil {
		h.remoteSized = map[string]*remoteSizeLease{}
	}
	if l := h.remoteSized[view]; l != nil {
		l.last = time.Now()
		return
	}
	l := &remoteSizeLease{last: time.Now()}
	h.remoteSized[view] = l
	h.armRemoteSize(view, l, h.sizeIdle())
}

// armRemoteSize checks l after wait; h.mu held.
func (h *agentHub) armRemoteSize(view string, l *remoteSizeLease, wait time.Duration) {
	l.timer = time.AfterFunc(wait, func() {
		h.mu.Lock()
		if h.remoteSized[view] != l {
			h.mu.Unlock()
			return
		}
		if left := h.sizeIdle() - time.Since(l.last); left > 0 {
			h.armRemoteSize(view, l, left)
			h.mu.Unlock()
			return
		}
		h.mu.Unlock()
		h.endRemoteSize(view)
	})
}

// remoteSizeSeen: the device asked something of view, whose state is s. A
// tab no device holds any more (taken back at the computer) goes back to its
// own size and its hold lease goes; one still held stays at the device's
// size, and held, a while longer.
func (h *agentHub) remoteSizeSeen(view string, s browserState) {
	// Still open on the device (any op, held or only watched): its size
	// stays a while longer (user 12-11).
	h.mu.Lock()
	if l := h.remoteSized[view]; l != nil {
		l.last = time.Now()
	}
	h.mu.Unlock()
	if s.Remote == "" {
		h.endRemoteHold(view)
		if s.TakenOver {
			// The user at the computer took it (the shell put the size back
			// itself): the computer wins until the device sizes it again.
			h.endRemoteSize(view)
		}
		return
	}
	h.leaseRemoteHold(view)
}

// endRemoteSize puts view's page back at its own size, if a device had
// sized it.
func (h *agentHub) endRemoteSize(view string) {
	h.mu.Lock()
	l := h.remoteSized[view]
	delete(h.remoteSized, view)
	h.mu.Unlock()
	if l == nil {
		return
	}
	l.timer.Stop()
	native := h.nativeImpl()
	win := h.window()
	if native == nil || win == nil {
		return
	}
	native.Command(win, browserRequest{Op: browserOpRemoteSize, ID: view})
}

// The hold itself ends when the device goes quiet for remoteHoldIdle: a
// phone gone offline, its app closed or killed, never sends release, and a
// held tab stays parked and rendering (off its tab) for nobody. Longer than
// remoteSizeIdle: the user may leave the app a while mid-hold (reading a
// texted code, approving a payment in another app). The page is handed back
// as by the device's 交还, without waking the agent (the hold was not
// finished); a device that comes back holds it again.
const remoteHoldIdle = 10 * time.Minute

func (h *agentHub) holdIdle() time.Duration {
	if h.remoteHoldIdle > 0 {
		return h.remoteHoldIdle
	}
	return remoteHoldIdle
}

// leaseRemoteHold starts (or renews) view's hold by a device.
func (h *agentHub) leaseRemoteHold(view string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.remoteHeld == nil {
		h.remoteHeld = map[string]*remoteSizeLease{}
	}
	if l := h.remoteHeld[view]; l != nil {
		l.last = time.Now()
		return
	}
	l := &remoteSizeLease{last: time.Now()}
	h.remoteHeld[view] = l
	h.armRemoteHold(view, l, h.holdIdle())
}

// armRemoteHold checks l after wait; h.mu held.
func (h *agentHub) armRemoteHold(view string, l *remoteSizeLease, wait time.Duration) {
	l.timer = time.AfterFunc(wait, func() {
		h.mu.Lock()
		if h.remoteHeld[view] != l {
			h.mu.Unlock()
			return
		}
		if left := h.holdIdle() - time.Since(l.last); left > 0 {
			h.armRemoteHold(view, l, left)
			h.mu.Unlock()
			return
		}
		delete(h.remoteHeld, view)
		h.mu.Unlock()
		h.expireRemoteHold(view)
	})
}

// expireRemoteHold hands view back from a device gone quiet, if a device
// still holds it (not taken back at the computer meanwhile).
func (h *agentHub) expireRemoteHold(view string) {
	native := h.nativeImpl()
	win := h.window()
	if native == nil || win == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s, err := h.state(ctx, view)
	if err != nil || s.Remote == "" {
		return
	}
	h.endRemoteSize(view)
	native.Command(win, browserRequest{Op: browserOpHandBack, ID: view})
}

// endRemoteHold drops view's hold lease (released, or taken back).
func (h *agentHub) endRemoteHold(view string) {
	h.mu.Lock()
	l := h.remoteHeld[view]
	delete(h.remoteHeld, view)
	h.mu.Unlock()
	if l != nil {
		l.timer.Stop()
	}
}
