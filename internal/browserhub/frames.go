package browserhub

// Cross-origin frames for the password card (Bot spec §33): a sign-in form inside a frame from
// another site (Apple's App Store Connect shows idmsa.apple.com's in one) is out of reach of the
// agent script in the top document, which reads only same-origin frames. The shells reach such
// frames by themselves (macOS: a frame script and WKFrameInfo; Windows: the DevTools protocol's
// frame targets) and run the same script there:
//
//	frames     payload "": [{id, url}] of the cross-origin frames the agent script can run in
//	evalFrame  payload {frame, body}: like eval, inside that frame
//
// The fields found in a frame are typed in with the virtual mouse and keyboard, which do not care
// which frame a point belongs to: the frame's own script says where the box is in its viewport,
// the top document where that viewport sits. The card names the frame's site, and the password is
// saved and checked for that site: it goes only where the card said.

import (
	"context"
	"encoding/json"
	"errors"
)

// frameRef is a frame a shell reached by itself.
type frameRef struct {
	ID  string `json:"id"`
	URL string `json:"url"`
}

// maxCredFrames: at most this many frames are searched for a sign-in form.
const maxCredFrames = 6

// crossFrames lists the cross-origin frames of the view's page; none when the shell cannot
// (an older shell, the cloud computer's browser).
func (h *agentHub) crossFrames(ctx context.Context, view string) []frameRef {
	raw, err := h.nativeCall(ctx, view, "frames", "")
	if err != nil {
		return nil
	}
	var out []frameRef
	if json.Unmarshal(raw, &out) != nil {
		return nil
	}
	if len(out) > maxCredFrames {
		out = out[:maxCredFrames]
	}
	return out
}

// evalFrame runs one agent op inside frame (evalOnce's counterpart; a ref lost there is not
// looked for again).
func (h *agentHub) evalFrame(ctx context.Context, view, frame, op string, args any) (json.RawMessage, error) {
	opJSON, _ := json.Marshal(op)
	argJSON, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	body := browserAgentJS + "\nreturn await __qiaoAgent(" + string(opJSON) + ", " + string(argJSON) + ");"
	payload, _ := json.Marshal(map[string]string{"frame": frame, "body": body})
	raw, err := h.nativeCall(ctx, view, "evalFrame", string(payload))
	return raw, cleanAgentError(err)
}

// evalIn runs op in the top document ("" frame) or in frame.
func (h *agentHub) evalIn(ctx context.Context, view, frame, op string, args any) (json.RawMessage, error) {
	if frame == "" {
		return h.eval(ctx, view, op, args)
	}
	return h.evalFrame(ctx, view, frame, op, args)
}

// frameCredFields looks for a sign-in form in the cross-origin frames: the first with a password
// box, else the first with an account or code box. Frame and Host say where it is.
//
// Only frames of the page's own site count (idmsa.apple.com in appstoreconnect.apple.com): the page
// around a frame can take the keyboard focus back at any moment, so a password typed for the frame
// could land in the page; and a page of another site that frames a sign-in form must not get that
// site's saved password filled for it (review 2026-12-07).
func (h *agentHub) frameCredFields(ctx context.Context, view string) (credFields, bool) {
	var first credFields
	found := false
	s, err := h.state(ctx, view)
	if err != nil {
		return first, false
	}
	top := hostOf(s.URL)
	for _, fr := range h.crossFrames(ctx, view) {
		raw, err := h.evalFrame(ctx, view, fr.ID, "credFields", map[string]any{})
		if err != nil {
			continue
		}
		var f credFields
		if json.Unmarshal(raw, &f) != nil || f.empty() {
			continue
		}
		f.Frame = fr.ID
		f.Host = hostOf(fr.URL)
		if raw, err := h.evalFrame(ctx, view, fr.ID, "where", map[string]any{}); err == nil {
			var w frameWhere
			if json.Unmarshal(raw, &w) == nil && hostOf(w.Href) != "" {
				f.Host = hostOf(w.Href)
			}
		}
		if f.Host == "" || !sameSite(top, f.Host) {
			continue
		}
		if f.Pass != "" {
			return f, true
		}
		if !found {
			first, found = f, true
		}
	}
	return first, found
}

// frameWhere is browser_agent.js where: the frame's address and viewport.
type frameWhere struct {
	Href string  `json:"href"`
	VW   float64 `json:"vw"`
	VH   float64 `json:"vh"`
}

// frameBox is browser_agent.js frameBox: where a frame's viewport sits in the top viewport.
type frameBox struct {
	Found bool    `json:"found"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Scale float64 `json:"scale"`
}

// topPoint maps a point in the frame's viewport to the top viewport.
func (b frameBox) topPoint(x, y float64) (float64, float64) {
	scale := b.Scale
	if scale <= 0 {
		scale = 1
	}
	return b.X + x*scale, b.Y + y*scale
}

// clickIn clicks ref with the virtual mouse, in the top document or in frame; false when the
// click could not be sent or the page did not see it (the caller falls back to a script).
func (h *agentHub) clickIn(ctx context.Context, view, frame, ref string, human bool) (bool, error) {
	if frame == "" {
		return h.virtualClick(ctx, view, ref, human)
	}
	// The box first (it scrolls the frame's own page), then where the frame sits in the top page
	// (which scrolls the top page, not the frame): the point is read after both moved.
	raw, err := h.evalFrame(ctx, view, frame, "resolve", map[string]any{"ref": ref, "arm": true})
	if err != nil {
		return false, err
	}
	var at resolved
	if err := json.Unmarshal(raw, &at); err != nil {
		return false, err
	}
	if at.Disabled {
		return false, errors.New("这个输入框是禁用状态")
	}
	if !at.Hit {
		return false, nil
	}
	raw, err = h.evalFrame(ctx, view, frame, "where", map[string]any{})
	if err != nil {
		return false, nil
	}
	var w frameWhere
	if json.Unmarshal(raw, &w) != nil || w.VW <= 0 {
		return false, nil
	}
	raw, err = h.eval(ctx, view, "frameBox", map[string]any{"href": w.Href, "vw": w.VW, "vh": w.VH})
	if err != nil {
		return false, nil
	}
	var box frameBox
	if json.Unmarshal(raw, &box) != nil || !box.Found {
		return false, nil
	}
	x, y := box.topPoint(at.X, at.Y)
	payload, _ := json.Marshal(map[string]any{"x": x, "y": y, "human": human})
	if _, err := h.nativeCall(ctx, view, "click", string(payload)); err != nil {
		return false, nil
	}
	raw, err = h.evalFrame(ctx, view, frame, "clicked", map[string]any{})
	if err != nil {
		return false, nil
	}
	var seen struct {
		Down    bool `json:"down"`
		Clicked bool `json:"clicked"`
		Unknown bool `json:"unknown"`
	}
	_ = json.Unmarshal(raw, &seen)
	return seen.Down || seen.Clicked || seen.Unknown, nil
}

// typeIn types value into ref with the virtual keyboard after clicking it, and checks it landed
// (check: the op that reads back, "matches" or "boxesValue"); false when it did not.
func (h *agentHub) typeIn(ctx context.Context, session, view, frame, ref, value string, boxes bool) bool {
	before, err := h.state(ctx, view)
	if err != nil {
		return false
	}
	careful := h.careful(session, view, before, false)
	if ok, err := h.clickIn(ctx, view, frame, ref, careful); err != nil || !ok {
		return false
	}
	// Type only when the box has the focus: keys go to whatever has it.
	raw, err := h.evalIn(ctx, view, frame, "prepareType", map[string]any{"ref": ref})
	var prep struct {
		OK bool `json:"ok"`
	}
	if err != nil || json.Unmarshal(raw, &prep) != nil || !prep.OK {
		return false
	}
	h.focusPage(view, true)
	defer h.focusPage(view, false)
	payload, _ := json.Marshal(map[string]any{"text": value, "human": careful})
	if _, err := h.nativeCall(ctx, view, "type", string(payload)); err != nil {
		return false
	}
	if boxes {
		raw, err = h.evalIn(ctx, view, frame, "boxesValue", map[string]any{"ref": ref})
		var got struct {
			Value string `json:"value"`
		}
		return err == nil && json.Unmarshal(raw, &got) == nil && got.Value == value
	}
	raw, err = h.evalIn(ctx, view, frame, "matches", map[string]any{"ref": ref, "value": value})
	var m struct {
		Match bool `json:"match"`
	}
	return err == nil && json.Unmarshal(raw, &m) == nil && m.Match
}

// scriptFill writes value at once (browser_agent.js fill, or fillBoxes for a code split into boxes).
func (h *agentHub) scriptFill(ctx context.Context, view, frame, ref, value string, boxes bool) error {
	op := "fill"
	if boxes {
		op = "fillBoxes"
	}
	raw, err := h.evalIn(ctx, view, frame, op, map[string]any{"ref": ref, "value": value})
	if err != nil {
		return err
	}
	var out struct {
		OK bool `json:"ok"`
	}
	if json.Unmarshal(raw, &out) == nil && !out.OK {
		return errors.New("输入框没有接受这段文字")
	}
	return nil
}
