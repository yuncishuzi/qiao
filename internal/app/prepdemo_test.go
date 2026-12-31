package app

import (
	"context"
	"testing"
	"time"
)

func TestPrepDemoDuration(t *testing.T) {
	for _, c := range []struct {
		env  string
		want time.Duration
	}{{"", 0}, {"x", 0}, {"-3", 0}, {"0", 0}, {"40", 40 * time.Second}, {"9999", 600 * time.Second}} {
		t.Setenv("QIAO_PREP_DEMO", c.env)
		if got := prepDemoDuration(); got != c.want {
			t.Fatalf("QIAO_PREP_DEMO=%q: got %v, want %v", c.env, got, c.want)
		}
	}
}

func TestRunPrepDemoPlaysDownloadThenUnpack(t *testing.T) {
	var got []PrepProgress
	runPrepDemo(context.Background(), func(p PrepProgress) { got = append(got, p) }, 400*time.Millisecond)
	if len(got) < 3 {
		t.Fatalf("too few steps: %d", len(got))
	}
	if got[0].Stage != "download" || got[0].Message != currentUI().DownloadingAgent {
		t.Fatalf("first = %+v", got[0])
	}
	last := got[len(got)-1]
	if last.Stage != "unpack" || last.Message != currentUI().InstallingAgent || last.Bytes != last.Total {
		t.Fatalf("last = %+v", last)
	}
	seenUnpack := false
	for _, p := range got {
		if p.Stage == "unpack" {
			seenUnpack = true
		} else if seenUnpack {
			t.Fatalf("download after unpack: %+v", p)
		}
	}
}
