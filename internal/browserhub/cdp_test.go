package browserhub

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestCDPEval(t *testing.T) {
	var params map[string]any
	if err := json.Unmarshal([]byte(cdpEvalParams("return await f();", 7)), &params); err != nil {
		t.Fatal(err)
	}
	if params["contextId"] != float64(7) || params["awaitPromise"] != true || params["returnByValue"] != true {
		t.Fatalf("params %v", params)
	}
	if expr, _ := params["expression"].(string); expr != "(async () => {\nreturn await f();\n})()" {
		t.Fatalf("expression %q", expr)
	}

	cases := []struct {
		name, result, want string
	}{
		{"object", `{"result":{"type":"object","value":{"refs":{"e1":{}}}}}`, `{"ok":true,"value":{"refs":{"e1":{}}}}`},
		{"undefined", `{"result":{"type":"undefined"}}`, `{"ok":true,"value":null}`},
		{"error", `{"result":{"type":"object","subtype":"error"},"exceptionDetails":{"text":"Uncaught","exception":{"description":"Error: [ref-missing] e3 不在了\n    at __qiaoAgent (<anonymous>:1:2)"}}}`, `{"error":"Error: [ref-missing] e3 不在了","ok":false}`},
		{"thrown string", `{"result":{},"exceptionDetails":{"text":"Uncaught","exception":{"type":"string","value":"boom"}}}`, `{"error":"boom","ok":false}`},
		{"bare", `{"result":{},"exceptionDetails":{"text":"Uncaught SyntaxError"}}`, `{"error":"Uncaught SyntaxError","ok":false}`},
		{"garbage", `nope`, `{"error":"页面返回了看不懂的结果","ok":false}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := cdpEvalReply(tc.result); got != tc.want {
				t.Fatalf("reply %s\nwant  %s", got, tc.want)
			}
		})
	}

	frame, err := cdpMainFrame(`{"frameTree":{"frame":{"id":"F1","url":"https://a/"},"childFrames":[{"frame":{"id":"F2"}}]}}`)
	if err != nil || frame != "F1" {
		t.Fatalf("main frame %q %v", frame, err)
	}
	if _, err := cdpMainFrame(`{}`); err == nil {
		t.Fatal("no frame accepted")
	}
	var world map[string]any
	_ = json.Unmarshal([]byte(cdpWorldParams("F1")), &world)
	if world["frameId"] != "F1" || world["worldName"] != "qiao-agent" {
		t.Fatalf("world params %v", world)
	}
	if ctx, err := cdpWorldContext(`{"executionContextId":12}`); err != nil || ctx != 12 {
		t.Fatalf("context %d %v", ctx, err)
	}
	if !cdpContextGone(errors.New(`Unspecified error: {"code":-32000,"message":"Cannot find context with specified id"}`)) {
		t.Fatal("lost context not recognised")
	}
	if cdpContextGone(errors.New("Execution context was destroyed.")) {
		t.Fatal("a script cut short by navigation would run twice")
	}
}
