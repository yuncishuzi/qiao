package app

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestOACLIEnvUsesOverrides(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("QIAO_OA_CLI_DIR", dir)
	t.Setenv("QIAO_OA_CLI_BASE_URL", "https://example.test/releases/")
	t.Setenv("QIAO_DWS_PATH", "/opt/dws")
	t.Setenv("QIAO_LARK_CLI_PATH", "")

	env := oaCLIEnv()
	if len(env) != 1 || !strings.HasPrefix(env[0], "QIAO_OA_CLI=") {
		t.Fatalf("env = %q", env)
	}
	var got oaCLIConfig
	if err := json.Unmarshal([]byte(strings.TrimPrefix(env[0], "QIAO_OA_CLI=")), &got); err != nil {
		t.Fatal(err)
	}
	osName, archName := runtimeOSArch()
	if got.Dir != dir || got.OS != osName || got.Arch != archName {
		t.Errorf("dir/os/arch = %q %q %q", got.Dir, got.OS, got.Arch)
	}
	if got.DWS.Version != dwsVersion || got.DWS.BaseURL != "https://example.test/releases/dws-v"+dwsVersion || got.DWS.Path != "/opt/dws" {
		t.Errorf("dws = %+v", got.DWS)
	}
	if got.Lark.Version != larkCLIVersion || got.Lark.BaseURL != "https://example.test/releases/lark-cli-v"+larkCLIVersion || got.Lark.Path != "" {
		t.Errorf("lark = %+v", got.Lark)
	}
	if got.WeCom.Version != wecomCLIVersion || got.WeCom.BaseURL != "https://example.test/releases/wecom-cli-v"+wecomCLIVersion {
		t.Errorf("wecom = %+v", got.WeCom)
	}
	if got.DWS.Guides != "https://example.test/releases/dws-guides-v"+dwsVersion || got.Lark.Guides != "" || got.WeCom.Guides != "https://example.test/releases/wecom-cli-guides-v"+wecomCLIVersion {
		t.Errorf("guides: dws %q lark %q wecom %q", got.DWS.Guides, got.Lark.Guides, got.WeCom.Guides)
	}
	if got.TMeet.Version != tmeetVersion || got.TMeet.BaseURL != "https://example.test/releases/tmeet-v"+tmeetVersion {
		t.Errorf("tmeet = %+v", got.TMeet)
	}
}

func TestOACLIBaseEmptyWithoutReleaseURL(t *testing.T) {
	t.Setenv("QIAO_OA_CLI_BASE_URL", "")
	saved := RuntimeBaseURL
	RuntimeBaseURL = ""
	t.Cleanup(func() { RuntimeBaseURL = saved })
	if got := oaCLIBase("dws-v1"); got != "" {
		t.Errorf("oaCLIBase = %q, want empty for a dev build", got)
	}
}

func TestOACLIDirDefaultsUnderClientDir(t *testing.T) {
	t.Setenv("QIAO_OA_CLI_DIR", "")
	if got, want := oaCLIDir(), filepath.Join(dshGoDir(), oaCLIDirName); got != want {
		t.Errorf("oaCLIDir = %q, want %q", got, want)
	}
}
