package app

import (
	"reflect"
	"strings"
	"testing"
)

func TestVideoEnv(t *testing.T) {
	old := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = old })
	t.Setenv("QIAO_RUNTIME_BASE_URL", "")

	RuntimeBaseURL = ""
	if got := videoEnv(); got != nil {
		t.Fatalf("dev build: videoEnv() = %v, want nothing", got)
	}
	// The plugins get the shell's own relay (componentrelay.go), not the address.
	RuntimeBaseURL = " https://github.com/example/qiao-runtime/releases/download/ "
	want := []string{"QIAO_RUNTIME_BASE_URL=" + componentBase()}
	if got := videoEnv(); !reflect.DeepEqual(got, want) || !strings.HasPrefix(want[0], "QIAO_RUNTIME_BASE_URL=http://127.0.0.1:") {
		t.Fatalf("videoEnv() = %v, want %v", got, want)
	}
	// An override in Qiao's own environment already reaches dsh through os.Environ.
	t.Setenv("QIAO_RUNTIME_BASE_URL", "http://127.0.0.1:9999")
	if got := videoEnv(); got != nil {
		t.Fatalf("with an override: videoEnv() = %v, want nothing", got)
	}
}
