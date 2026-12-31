//go:build !darwin && !windows

package app

import "testing"

// The Browser tabs are on macOS and Windows only. Elsewhere (Linux
// development builds) the shell serves no agent endpoint, so dsh gets no
// QIAO_BROWSER_API and dsh-qiao-browser registers no tools or skill.
func TestNoBrowserOffMacOS(t *testing.T) {
	if browserNativeImpl != nil {
		t.Fatal("a native browser off macOS")
	}
	if env := browserAgentEnv(); len(env) != 0 {
		t.Fatalf("browser env off macOS: %v", env)
	}
}
