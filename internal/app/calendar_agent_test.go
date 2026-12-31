package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// calendarCallFixture posts one request to the loopback handler with a valid
// token and this test's own settings file.
func calendarCallFixture(t *testing.T, body string) (int, calendarReply) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/calendar", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer tok")
	rec := httptest.NewRecorder()
	calendarHandler("tok").ServeHTTP(rec, req)
	var reply calendarReply
	if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return rec.Code, reply
}

// The switch lives beside the shell's own state, not in a workspace.
func TestCalendarSwitchDefaultsOffAndRoundTrips(t *testing.T) {
	path := filepath.Join(t.TempDir(), "calendar.json")
	t.Setenv("QIAO_CALENDAR_SETTINGS", path)

	if calendarEnabled() {
		t.Fatal("the calendar must be off until the user switches it on")
	}
	_, reply := calendarCallFixture(t, `{"op":"settings"}`)
	if !reply.OK {
		t.Fatalf("settings: %+v", reply)
	}
	if enabled, _ := reply.Value.(map[string]any)["enabled"].(bool); enabled {
		t.Fatalf("settings said enabled=%v", enabled)
	}

	// The card writes the same op, which must work while the calendar is off:
	// a switched-off shell with no way to switch it on would be a dead end.
	_, reply = calendarCallFixture(t, `{"op":"settings","args":{"enabled":true}}`)
	if !reply.OK {
		t.Fatalf("enable: %+v", reply)
	}
	if !calendarEnabled() {
		t.Fatal("the switch was not written")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("settings file: %v", err)
	}
	if value := reply.Value.(map[string]any); value["enabled"] != true || value["restartRequired"] != true {
		t.Fatalf("enable reply = %#v", value)
	}
}

// With the switch off the endpoint still answers, but every calendar operation
// is refused rather than reaching EventKit.
func TestCalendarOperationsAreRefusedWhileOff(t *testing.T) {
	t.Setenv("QIAO_CALENDAR_SETTINGS", filepath.Join(t.TempDir(), "calendar.json"))
	_, reply := calendarCallFixture(t, `{"op":"list","args":{}}`)
	if reply.OK || reply.Error == nil || reply.Error.Code != "calendar_disabled" {
		t.Fatalf("reply = %+v, want calendar_disabled", reply)
	}
	if !strings.Contains(reply.Error.Message, "重启 Qiao") {
		t.Fatalf("message should say a restart is needed: %q", reply.Error.Message)
	}
}

func TestCalendarHandlerRejectsBadRequests(t *testing.T) {
	t.Setenv("QIAO_CALENDAR_SETTINGS", filepath.Join(t.TempDir(), "calendar.json"))

	rec := httptest.NewRecorder()
	calendarHandler("tok").ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/calendar", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("GET = %d, want 404", rec.Code)
	}

	req := httptest.NewRequest(http.MethodPost, "/calendar", strings.NewReader(`{"op":"settings"}`))
	req.Header.Set("Authorization", "Bearer wrong")
	rec = httptest.NewRecorder()
	calendarHandler("tok").ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bad token = %d, want 401", rec.Code)
	}
}

// Without EventKit (or before the platform sets it) the platform is named, so
// the card can say why its tools are missing.
func TestCalendarPlatformNamesTheBackend(t *testing.T) {
	if calendarPlatform() == "" {
		t.Fatal("the platform must have a name")
	}
}
