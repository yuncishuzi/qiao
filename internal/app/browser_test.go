package app

import (
	"reflect"
	"testing"
)

func TestParseBrowserMessage(t *testing.T) {
	cases := []struct {
		name    string
		message string
		matched bool
		ok      bool
		want    browserRequest
	}{
		{"other message", "qiao:open:https://example.com", false, false, browserRequest{}},
		{"bad json", "qiao:browser:{", true, false, browserRequest{}},
		{"reset", `qiao:browser:{"op":"reset"}`, true, true, browserRequest{Op: "reset"}},
		{
			"show with url",
			`qiao:browser:{"op":"show","id":"tab-1","url":"https://example.com/a","x":10,"y":48,"w":400,"h":600}`,
			true, true,
			browserRequest{Op: "show", ID: "tab-1", URL: "https://example.com/a", X: 10, Y: 48, W: 400, H: 600},
		},
		{"show without url", `qiao:browser:{"op":"show","id":"t","x":0,"y":0,"w":1,"h":1}`, true, true, browserRequest{Op: "show", ID: "t", W: 1, H: 1}},
		{"show empty rect", `qiao:browser:{"op":"show","id":"t","x":0,"y":0,"w":0,"h":10}`, true, false, browserRequest{}},
		{"show negative", `qiao:browser:{"op":"show","id":"t","x":-5,"y":0,"w":10,"h":10}`, true, false, browserRequest{}},
		{"show file url", `qiao:browser:{"op":"show","id":"t","url":"file:///etc/passwd","w":10,"h":10}`, true, false, browserRequest{}},
		{"load http", `qiao:browser:{"op":"load","id":"t","url":"http://localhost:3000/"}`, true, true, browserRequest{Op: "load", ID: "t", URL: "http://localhost:3000/"}},
		{"load javascript", `qiao:browser:{"op":"load","id":"t","url":"javascript:alert(1)"}`, true, false, browserRequest{}},
		{"load credentials", `qiao:browser:{"op":"load","id":"t","url":"https://u:p@example.com"}`, true, false, browserRequest{}},
		{"load without url", `qiao:browser:{"op":"load","id":"t"}`, true, false, browserRequest{}},
		{"back", `qiao:browser:{"op":"back","id":"t"}`, true, true, browserRequest{Op: "back", ID: "t"}},
		{"close", `qiao:browser:{"op":"close","id":"t"}`, true, true, browserRequest{Op: "close", ID: "t"}},
		{"freeze", `qiao:browser:{"op":"freeze","id":"t"}`, true, true, browserRequest{Op: "freeze", ID: "t"}},
		{"freeze with mask", `qiao:browser:{"op":"freeze","id":"t","dim":[0,0,0,0.24]}`, true, true, browserRequest{Op: "freeze", ID: "t", Dim: []float64{0, 0, 0, 0.24}}},
		{"bad id", `qiao:browser:{"op":"hide","id":"a b"}`, true, false, browserRequest{}},
		{"missing id", `qiao:browser:{"op":"reload"}`, true, false, browserRequest{}},
		{"unknown op", `qiao:browser:{"op":"eval","id":"t"}`, true, false, browserRequest{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, matched, ok := parseBrowserMessage(tc.message)
			if matched != tc.matched || ok != tc.ok {
				t.Fatalf("matched, ok = %v, %v; want %v, %v", matched, ok, tc.matched, tc.ok)
			}
			if ok && !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("request = %+v; want %+v", got, tc.want)
			}
		})
	}
}

func TestHandleBrowserMessageClaimsOnlyItsPrefix(t *testing.T) {
	if handleBrowserMessage(nil, "qiao:sign-out") {
		t.Fatal("claimed a message without the browser prefix")
	}
	if !handleBrowserMessage(nil, "qiao:browser:{") {
		t.Fatal("a malformed browser message should still be claimed, not passed on")
	}
	if !handleBrowserMessage(nil, `qiao:browser:{"op":"reset"}`) {
		t.Fatal("did not claim a valid browser message")
	}
}

// A freeze's mask colour: clamped to 8-bit sRGB and alpha 0-1; none, a
// near-transparent one or a malformed one lays nothing over the view.
func TestBrowserDim(t *testing.T) {
	r, g, b, a, ok := browserDim([]float64{0, 0, 0, 0.24})
	if !ok || r != 0 || g != 0 || b != 0 || a != 0.24 {
		t.Fatalf("black mask = %v %v %v %v %v", r, g, b, a, ok)
	}
	r, g, b, a, ok = browserDim([]float64{300, -4, 127.6, 2})
	if !ok || r != 255 || g != 0 || b != 128 || a != 1 {
		t.Fatalf("clamped = %v %v %v %v %v", r, g, b, a, ok)
	}
	for _, dim := range [][]float64{nil, {0, 0, 0}, {0, 0, 0, 0}, {0, 0, 0, 0.004}} {
		if _, _, _, _, ok := browserDim(dim); ok {
			t.Errorf("browserDim(%v) laid a mask", dim)
		}
	}
}
