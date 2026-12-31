package app

import (
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestWithDevToolsSetsOrDropsTheSwitch(t *testing.T) {
	in := []string{"A=1", "QIAO_DEV_TOOLS=0", "qiao_dev_tools=yes", "B=2"}
	if got, want := withDevTools(in, true), []string{"A=1", "B=2", "QIAO_DEV_TOOLS=1"}; !slices.Equal(got, want) {
		t.Fatalf("on: got %v, want %v", got, want)
	}
	if got, want := withDevTools(in, false), []string{"A=1", "B=2"}; !slices.Equal(got, want) {
		t.Fatalf("off: got %v, want %v", got, want)
	}
}

func TestLaunchEnvCarriesDevToolsInDevBuilds(t *testing.T) {
	t.Setenv("DSH_SKIP_LOGIN_PATH", "1")
	t.Setenv("QIAO_DEV_TOOLS", "0")
	env := launchEnv("/tmp/dsh-home", resolvedDSH{Kind: sourceManual})
	var got []string
	for _, e := range env {
		if strings.HasPrefix(e, devToolsKey+"=") {
			got = append(got, e)
		}
	}
	var want []string
	if devToolsOn {
		want = []string{"QIAO_DEV_TOOLS=1"}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("launchEnv QIAO_DEV_TOOLS entries = %v, want %v", got, want)
	}
}

func TestWithDesktopToolsAndEffortStep(t *testing.T) {
	in := []string{"A=1", "QIAO_DESKTOP_TOOLS=0", "B=2"}
	if got, want := withDesktopTools(in, true), []string{"A=1", "B=2", "QIAO_DESKTOP_TOOLS=1"}; !slices.Equal(got, want) {
		t.Fatalf("on: got %v, want %v", got, want)
	}
	if got, want := withDesktopTools(in, false), []string{"A=1", "B=2"}; !slices.Equal(got, want) {
		t.Fatalf("off: got %v, want %v", got, want)
	}
	if got, want := withCUAEffortStep([]string{"A=1"}, true), []string{"A=1", "QIAO_CUA_EFFORT_STEP=1"}; !slices.Equal(got, want) {
		t.Fatalf("effort step on: got %v, want %v", got, want)
	}
	if got, want := withCUAEffortStep([]string{"QIAO_CUA_EFFORT_STEP=0"}, true), []string{"QIAO_CUA_EFFORT_STEP=0"}; !slices.Equal(got, want) {
		t.Fatalf("effort step given: got %v, want %v", got, want)
	}
	if got := withCUAEffortStep([]string{"A=1"}, false); !slices.Equal(got, []string{"A=1"}) {
		t.Fatalf("effort step without the desktop tool: got %v", got)
	}
}

// Dev builds and macOS release builds turn computer use on; Windows release builds do not.
func TestDesktopToolsOnPerBuild(t *testing.T) {
	want := devToolsOn || runtime.GOOS == "darwin"
	if desktopToolsOn != want {
		t.Fatalf("desktopToolsOn = %v, want %v (devToolsOn %v, GOOS %s)", desktopToolsOn, want, devToolsOn, runtime.GOOS)
	}
}
