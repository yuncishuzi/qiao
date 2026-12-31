package browserhub

import (
	"encoding/json"
	"testing"
)

func TestCDPFrameTargets(t *testing.T) {
	ft, ok := cdpAttached(`{"sessionId":"S1","targetInfo":{"targetId":"T1","type":"iframe","url":"https://idmsa.apple.com/appleauth/auth/signin"},"waitingForDebugger":false}`)
	if !ok || ft.Session != "S1" || ft.Target != "T1" || ft.URL != "https://idmsa.apple.com/appleauth/auth/signin" {
		t.Fatalf("attached = %+v %v", ft, ok)
	}
	if _, ok := cdpAttached(`{"sessionId":"S2","targetInfo":{"targetId":"T2","type":"worker","url":"x"}}`); ok {
		t.Fatal("a worker is not a frame")
	}
	if cdpDetached(`{"sessionId":"S1","targetId":"T1"}`) != "S1" {
		t.Fatal("detached session")
	}
	if id, url := cdpTargetURL(`{"targetInfo":{"targetId":"T1","type":"iframe","url":"https://b/"}}`); id != "T1" || url != "https://b/" {
		t.Fatalf("changed = %s %s", id, url)
	}
}

func TestCDPCrossFramesListsOtherOriginsOnly(t *testing.T) {
	tree := `{"frameTree":{"frame":{"id":"M","url":"https://appstoreconnect.apple.com/","securityOrigin":"https://appstoreconnect.apple.com"},
	"childFrames":[
	 {"frame":{"id":"A","url":"https://idmsa.apple.com/signin","securityOrigin":"https://idmsa.apple.com"}},
	 {"frame":{"id":"B","url":"https://appstoreconnect.apple.com/x","securityOrigin":"https://appstoreconnect.apple.com"},
	  "childFrames":[{"frame":{"id":"C","url":"https://ads.example/","securityOrigin":"https://ads.example"}}]},
	 {"frame":{"id":"D","url":"about:blank","securityOrigin":"://"}}]}}`
	got := cdpCrossFrames(tree)
	if len(got) != 2 || got[0].ID != "p:A" || got[1].ID != "p:C" {
		t.Fatalf("frames = %+v", got)
	}
}

func TestCDPFrameListAndEvalFrameArgs(t *testing.T) {
	reply := cdpFrameList([]cdpFrameTarget{{Session: "S1", URL: "https://a/"}, {Session: "S2", URL: "https://b/"}}, []frameRef{{ID: "p:A", URL: "https://c/"}})
	var out struct {
		OK    bool       `json:"ok"`
		Value []frameRef `json:"value"`
	}
	if json.Unmarshal([]byte(reply), &out) != nil || !out.OK || len(out.Value) != 3 || out.Value[0].ID != "s:S2" || out.Value[2].ID != "p:A" {
		t.Fatalf("list = %s", reply)
	}
	kind, id, body, err := cdpEvalFrameArgs(`{"frame":"s:S1","body":"return 1"}`)
	if err != nil || kind != "s" || id != "S1" || body != "return 1" {
		t.Fatalf("args = %s %s %s %v", kind, id, body, err)
	}
	if _, _, _, err := cdpEvalFrameArgs(`{"frame":"x","body":"return 1"}`); err == nil {
		t.Fatal("bad frame id taken")
	}
}
