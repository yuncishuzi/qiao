package app

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestFromMainFrame(t *testing.T) {
	cases := []struct {
		name   string
		goos   string
		origin *application.OriginInfo
		want   bool
	}{
		{"mac page", "darwin", &application.OriginInfo{Origin: "http://127.0.0.1:4000/", IsMainFrame: true}, true},
		{"mac iframe (workbench sandbox, Studio)", "darwin", &application.OriginInfo{Origin: "null", IsMainFrame: false}, false},
		{"mac same-origin iframe", "darwin", &application.OriginInfo{Origin: "http://127.0.0.1:4000/x", IsMainFrame: false}, false},
		{"mac no origin", "darwin", nil, false},
		{"windows page", "windows", &application.OriginInfo{Origin: "http://wails.localhost/", TopOrigin: "http://wails.localhost/"}, true},
		{"windows page, path differs", "windows", &application.OriginInfo{Origin: "http://127.0.0.1:4000/a?x", TopOrigin: "http://127.0.0.1:4000/"}, true},
		{"windows other document", "windows", &application.OriginInfo{Origin: "http://127.0.0.1:4747/", TopOrigin: "http://127.0.0.1:4000/"}, false},
		{"windows opaque frame", "windows", &application.OriginInfo{Origin: "null", TopOrigin: "http://127.0.0.1:4000/"}, false},
		{"windows no top (source unknown)", "windows", &application.OriginInfo{Origin: ""}, true},
	}
	for _, c := range cases {
		if got := fromMainFrame(c.origin, c.goos); got != c.want {
			t.Errorf("%s: fromMainFrame = %v, want %v", c.name, got, c.want)
		}
	}
}
