//go:build windows

package app

// Cross-origin frames for the password card (browserhub frames.go) on Windows:
// the page auto-attaches its frame targets (site isolation puts a frame from
// another site in a process of its own) and keeps their flat sessions; op
// frames lists them, with any cross-origin frame still in the page's own
// process, and op evalFrame runs browser_agent.js in an isolated world inside
// one. The virtual mouse and keyboard need nothing new: Input.dispatch*
// events on the page are routed into whatever frame is under the point or
// has the focus.

import (
	"encoding/json"
	"strings"
)

// framesWatch starts the frame targets' bookkeeping on a new view.
func (t *winTab) framesWatch() {
	t.frameTargets = nil
	t.frameCtx = map[string]int64{}
	gen := t.gen
	live := func() bool { return !t.closed && t.gen == gen }
	t.logErr("frame attach", t.view.OnDevTools("Target.attachedToTarget", func(params string) {
		if !live() {
			return
		}
		if ft, ok := cdpAttached(params); ok {
			t.frameTargets = append(t.frameTargets, ft)
			if len(t.frameTargets) > 16 {
				t.frameTargets = t.frameTargets[len(t.frameTargets)-16:]
			}
		}
	}))
	t.logErr("frame detach", t.view.OnDevTools("Target.detachedFromTarget", func(params string) {
		if !live() {
			return
		}
		session := cdpDetached(params)
		for i, ft := range t.frameTargets {
			if ft.Session == session {
				t.frameTargets = append(t.frameTargets[:i:i], t.frameTargets[i+1:]...)
				break
			}
		}
		delete(t.frameCtx, "s:"+session)
	}))
	t.logErr("frame info", t.view.OnDevTools("Target.targetInfoChanged", func(params string) {
		if !live() {
			return
		}
		target, url := cdpTargetURL(params)
		for i := range t.frameTargets {
			if t.frameTargets[i].Target == target && url != "" {
				t.frameTargets[i].URL = url
				// A new document in the frame: its world is gone with the old one.
				delete(t.frameCtx, "s:"+t.frameTargets[i].Session)
			}
		}
	}))
	t.cdp("Target.setAutoAttach", json.RawMessage(cdpAutoAttachParams), nil)
}

// frameOp answers ops frames and evalFrame.
func (t *winTab) frameOp(req int64, op, payload string) {
	if op == "frames" {
		t.cdp("Page.getFrameTree", map[string]any{}, func(result string, err error) {
			var inPage []frameRef
			if err == nil {
				inPage = cdpCrossFrames(result)
			}
			browserAgents.Reply(req, cdpFrameList(t.frameTargets, inPage))
		})
		return
	}
	kind, id, body, err := cdpEvalFrame(payload)
	if err != nil {
		browserAgents.Reply(req, winReplyFail(err.Error()))
		return
	}
	t.evalInFrame(req, kind, id, body, true)
}

// frameCall runs one DevTools method in the frame's session ("s") or, for a
// frame in the page's process ("p"), on the page.
func (t *winTab) frameCall(kind, id, method, params string, done func(string, error)) {
	if t.closed || t.view == nil {
		done("", errNoView)
		return
	}
	var err error
	if kind == "s" {
		err = t.view.CallDevToolsForSession(id, method, params, done)
	} else {
		err = t.view.CallDevTools(method, params, done)
	}
	if err != nil {
		done("", err)
	}
}

// evalInFrame runs body in the agent's isolated world inside the frame, made
// on first use (the frame target's main frame id is its target id).
func (t *winTab) evalInFrame(req int64, kind, id, body string, retry bool) {
	key := kind + ":" + id
	frameID := id
	if kind == "s" {
		frameID = ""
		for _, ft := range t.frameTargets {
			if ft.Session == id {
				frameID = ft.Target
			}
		}
		if frameID == "" {
			browserAgents.Reply(req, winReplyFail("frame/gone：这个内嵌页已经不在了"))
			return
		}
	}
	run := func(ctx int64) {
		t.frameCall(kind, id, "Runtime.evaluate", cdpEvalParams(body, ctx), func(result string, err error) {
			if err != nil {
				if retry && (cdpContextGone(err) || strings.Contains(err.Error(), "No frame")) {
					delete(t.frameCtx, key)
					t.evalInFrame(req, kind, id, body, false)
					return
				}
				browserAgents.Reply(req, winReplyFail(err.Error()))
				return
			}
			browserAgents.Reply(req, cdpEvalReply(result))
		})
	}
	if ctx := t.frameCtx[key]; ctx != 0 {
		run(ctx)
		return
	}
	t.frameCall(kind, id, "Page.createIsolatedWorld", cdpWorldParams(frameID), func(result string, err error) {
		if err != nil {
			browserAgents.Reply(req, winReplyFail("frame/gone："+err.Error()))
			return
		}
		ctx, err := cdpWorldContext(result)
		if err != nil {
			browserAgents.Reply(req, winReplyFail(err.Error()))
			return
		}
		if t.frameCtx == nil {
			t.frameCtx = map[string]int64{}
		}
		t.frameCtx[key] = ctx
		run(ctx)
	})
}
