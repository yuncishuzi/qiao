package app

import (
	"strings"
	"testing"
)

func TestParseNotifyMessage(t *testing.T) {
	req, ok := parseNotifyMessage(`qiao:notify:{"id":"s1:approval","title":"整理周报","body":"等待审批","target":{"kind":"session","id":"s1"}}`)
	if !ok || req.ID != "s1:approval" || req.Title != "整理周报" || req.Body != "等待审批" || string(req.Target) != `{"kind":"session","id":"s1"}` {
		t.Fatalf("parsed %+v, %v", req, ok)
	}
	if _, ok := parseNotifyMessage("qiao:open:https://x"); ok {
		t.Fatal("another message was taken as a notification")
	}
	if req, ok := parseNotifyMessage("qiao:notify:{bad"); !ok || req.Title != "" {
		t.Fatalf("a broken payload should be swallowed with no title, got %+v, %v", req, ok)
	}
	long, _ := parseNotifyMessage(`qiao:notify:{"title":"` + strings.Repeat("长", 500) + `"}`)
	if n := len([]rune(long.Title)); n != notifyTitleMax {
		t.Fatalf("title has %d runes, want %d", n, notifyTitleMax)
	}
}

func TestClickScript(t *testing.T) {
	if got := clickScript(`{"kind":"bot","id":"b2"}`); got != `window.dispatchEvent(new CustomEvent("qiao:notification-click",{detail:{"kind":"bot","id":"b2"}}))` {
		t.Fatalf("got %s", got)
	}
	// Anything that is not JSON never reaches the page as code.
	if got := clickScript(`"});alert(1);//`); !strings.Contains(got, "detail:null") {
		t.Fatalf("got %s", got)
	}
}
