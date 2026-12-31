package browserhub

// The DevTools protocol pieces both CDP shells share: the Windows shell
// (WebView2's CallDevToolsProtocolMethod, internal/app/browser_windows.go) and
// the cloud computer's browser service (cmd/qiao-browserd, over a WebSocket).

import (
	"encoding/json"
	"fmt"
	"strings"
)

// winReplyOK and winReplyFail are browserAgents.reply payloads.
func winReplyOK(value any) string {
	b, err := json.Marshal(map[string]any{"ok": true, "value": value})
	if err != nil {
		return winReplyFail("reply_encode_failed：页面返回的结果编码失败（" + err.Error() + "）")
	}
	return string(b)
}

func winReplyFail(message string) string {
	b, _ := json.Marshal(map[string]any{"ok": false, "error": message})
	return string(b)
}

// The agent's "eval" op runs browser_agent.js through the DevTools protocol:
// Runtime.evaluate in an isolated world ("qiao-agent", like the macOS
// content world), so page scripts cannot reach it, awaiting the async body.
// The world is kept per document, so the ref table observe fills is still
// there on the next call.

const winAgentWorld = "qiao-agent"

// cdpEvalParams wraps payload (an async function body, as macOS'
// callAsyncJavaScript takes it) for Runtime.evaluate in context ctx.
func cdpEvalParams(payload string, ctx int64) string {
	b, _ := json.Marshal(map[string]any{
		"expression":    "(async () => {\n" + payload + "\n})()",
		"contextId":     ctx,
		"awaitPromise":  true,
		"returnByValue": true,
		"userGesture":   true,
	})
	return string(b)
}

// cdpMainFrame reads the main frame's id from Page.getFrameTree.
func cdpMainFrame(result string) (string, error) {
	var tree struct {
		FrameTree struct {
			Frame struct {
				ID string `json:"id"`
			} `json:"frame"`
		} `json:"frameTree"`
	}
	if err := json.Unmarshal([]byte(result), &tree); err != nil || tree.FrameTree.Frame.ID == "" {
		return "", fmt.Errorf("页面还没有可用的文档")
	}
	return tree.FrameTree.Frame.ID, nil
}

func cdpWorldParams(frame string) string {
	b, _ := json.Marshal(map[string]any{"frameId": frame, "worldName": winAgentWorld})
	return string(b)
}

// cdpWorldContext reads Page.createIsolatedWorld's execution context id.
func cdpWorldContext(result string) (int64, error) {
	var out struct {
		ID int64 `json:"executionContextId"`
	}
	if err := json.Unmarshal([]byte(result), &out); err != nil || out.ID == 0 {
		return 0, fmt.Errorf("没能在页面里建立 agent 的脚本环境")
	}
	return out.ID, nil
}

// cdpContextGone reports a Runtime.evaluate failure that means the world
// went away with its document before the script ran: safe to run again in
// a fresh world.
func cdpContextGone(err error) bool {
	return err != nil && strings.Contains(err.Error(), "Cannot find context with specified id")
}

// cdpEvalReply turns Runtime.evaluate's result into the agent's reply.
func cdpEvalReply(result string) string {
	var out struct {
		Result struct {
			Type  string          `json:"type"`
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		Exception *struct {
			Text      string `json:"text"`
			Exception *struct {
				Description string          `json:"description"`
				Value       json.RawMessage `json:"value"`
			} `json:"exception"`
		} `json:"exceptionDetails"`
	}
	if err := json.Unmarshal([]byte(result), &out); err != nil {
		return winReplyFail("页面返回了看不懂的结果")
	}
	if out.Exception != nil {
		msg := out.Exception.Text
		if e := out.Exception.Exception; e != nil {
			switch {
			case e.Description != "":
				msg = e.Description
			case len(e.Value) > 0:
				var s string
				if json.Unmarshal(e.Value, &s) == nil {
					msg = s
				} else {
					msg = string(e.Value)
				}
			}
		}
		// The stack is for DevTools, not for the agent.
		if i := strings.Index(msg, "\n    at "); i >= 0 {
			msg = msg[:i]
		}
		return winReplyFail(msg)
	}
	value := out.Result.Value
	if len(value) == 0 {
		value = json.RawMessage("null")
	}
	return winReplyOK(value)
}

// Cross-origin frames on the DevTools protocol (frames.go's frames / evalFrame).
// With site isolation a frame from another site is a target of its own: the
// page auto-attaches them (cdpAutoAttachParams) and each comes as a flat
// session (Target.attachedToTarget). Without it such a frame stays in the
// page's frame tree and runs in a world of its own made from the page's
// session. Ids for the hub: "s:<session>" and "p:<frameId>".

// cdpAutoAttachParams: attach the page's frame targets as flat sessions,
// without pausing them.
const cdpAutoAttachParams = `{"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}`

// cdpFrameTarget is an attached frame target.
type cdpFrameTarget struct {
	Session string
	Target  string
	URL     string
}

// cdpAttached reads Target.attachedToTarget; ok only for a frame target.
func cdpAttached(params string) (cdpFrameTarget, bool) {
	var ev struct {
		SessionID  string `json:"sessionId"`
		TargetInfo struct {
			TargetID string `json:"targetId"`
			Type     string `json:"type"`
			URL      string `json:"url"`
		} `json:"targetInfo"`
	}
	if json.Unmarshal([]byte(params), &ev) != nil || ev.SessionID == "" || ev.TargetInfo.Type != "iframe" {
		return cdpFrameTarget{}, false
	}
	return cdpFrameTarget{Session: ev.SessionID, Target: ev.TargetInfo.TargetID, URL: ev.TargetInfo.URL}, true
}

// cdpDetached reads Target.detachedFromTarget's session.
func cdpDetached(params string) string {
	var ev struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal([]byte(params), &ev)
	return ev.SessionID
}

// cdpTargetURL reads Target.targetInfoChanged: the target and its address.
func cdpTargetURL(params string) (target, url string) {
	var ev struct {
		TargetInfo struct {
			TargetID string `json:"targetId"`
			URL      string `json:"url"`
		} `json:"targetInfo"`
	}
	_ = json.Unmarshal([]byte(params), &ev)
	return ev.TargetInfo.TargetID, ev.TargetInfo.URL
}

// cdpCrossFrames lists the frames in a Page.getFrameTree result whose origin
// is not the main frame's (frames from other sites kept in the page's own
// process), as frame refs.
func cdpCrossFrames(result string) []frameRef {
	type node struct {
		Frame struct {
			ID             string `json:"id"`
			URL            string `json:"url"`
			SecurityOrigin string `json:"securityOrigin"`
		} `json:"frame"`
		ChildFrames []json.RawMessage `json:"childFrames"`
	}
	var tree struct {
		FrameTree json.RawMessage `json:"frameTree"`
	}
	if json.Unmarshal([]byte(result), &tree) != nil {
		return nil
	}
	var root node
	if json.Unmarshal(tree.FrameTree, &root) != nil {
		return nil
	}
	origin := root.Frame.SecurityOrigin
	var out []frameRef
	var walk func(children []json.RawMessage)
	walk = func(children []json.RawMessage) {
		for _, raw := range children {
			var n node
			if json.Unmarshal(raw, &n) != nil {
				continue
			}
			if n.Frame.SecurityOrigin != origin && strings.HasPrefix(n.Frame.URL, "http") {
				out = append(out, frameRef{ID: "p:" + n.Frame.ID, URL: n.Frame.URL})
			}
			walk(n.ChildFrames)
		}
	}
	walk(root.ChildFrames)
	return out
}

// cdpFrameList is op frames' reply: the attached frame targets (newest
// first) and the cross-origin frames in the page's process.
func cdpFrameList(targets []cdpFrameTarget, inPage []frameRef) string {
	out := make([]frameRef, 0, len(targets)+len(inPage))
	for i := len(targets) - 1; i >= 0; i-- {
		out = append(out, frameRef{ID: "s:" + targets[i].Session, URL: targets[i].URL})
	}
	out = append(out, inPage...)
	return winReplyOK(out)
}

// cdpEvalFrameArgs reads op evalFrame's payload: where ("s" session or "p"
// frame in the page), its id, and the script.
func cdpEvalFrameArgs(payload string) (kind, id, body string, err error) {
	var args struct {
		Frame string `json:"frame"`
		Body  string `json:"body"`
	}
	if json.Unmarshal([]byte(payload), &args) != nil || args.Body == "" {
		return "", "", "", fmt.Errorf("evalFrame 的参数不对")
	}
	kind, id, ok := strings.Cut(args.Frame, ":")
	if !ok || id == "" || (kind != "s" && kind != "p") {
		return "", "", "", fmt.Errorf("frame/gone：这个内嵌页已经不在了")
	}
	return kind, id, args.Body, nil
}
