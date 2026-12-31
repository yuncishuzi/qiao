package app

import (
	"encoding/json"
	"os"
	"strings"
)

// OA connectors (plugins/dsh-qiao-connectors) query DingTalk and Feishu
// through their official CLIs, dws (github.com/DingTalk-Real-AI/
// dingtalk-workspace-cli, Apache-2.0) and lark-cli (github.com/larksuite/cli,
// MIT), signed in as the user on this machine. Most companies use only one of
// the two, so unlike bsk the shell does not install them before dsh starts:
// the plugin downloads one the first time the user connects it.
// scripts/publish-oa-cli.sh republishes each pinned upstream release as
// release dws-v<ver> / lark-cli-v<ver> of the qiao-runtime repo, one gzipped
// binary per platform plus SHA256SUMS, because GitHub is slow from China.

// dwsVersion and larkCLIVersion pin the CLIs this build downloads. The plugin
// never runs their self-updaters (they also sync upstream agent skills); a new
// version ships with a client release.
// wecomCLIVersion (wecom-cli, @wecom/cli, MIT) and tmeetVersion (tmeet,
// @tencentcloud/tmeet) come from npm, republished the same way (WeCom and
// Tencent Meeting connectors, 12-14).
const (
	dwsVersion      = "1.0.72"
	larkCLIVersion  = "1.0.101"
	wecomCLIVersion = "1.3.5"
	tmeetVersion    = "1.1.4"
)

const oaCLIDirName = "oa-cli"

func oaCLIDir() string {
	if d := strings.TrimSpace(os.Getenv("QIAO_OA_CLI_DIR")); d != "" {
		return d
	}
	return installDirPath(oaCLIDirName)
}

// oaCLIBase is the release directory holding one CLI's gzipped binaries:
// QIAO_OA_CLI_BASE_URL/<tag> when set (dev and tests), else
// <RuntimeBaseURL>/<tag>. Dev builds have neither and leave the URL empty;
// the plugin then only uses a CLI handed in by QIAO_DWS_PATH /
// QIAO_LARK_CLI_PATH.
func oaCLIBase(tag string) string {
	base := strings.TrimSpace(os.Getenv("QIAO_OA_CLI_BASE_URL"))
	if base == "" {
		base = componentBase()
	}
	base = strings.TrimRight(base, "/")
	if base == "" {
		return ""
	}
	return base + "/" + tag
}

type oaCLISource struct {
	Version string `json:"version"`
	BaseURL string `json:"baseUrl"`
	// Path is a CLI the developer already has (QIAO_DWS_PATH /
	// QIAO_LARK_CLI_PATH); the plugin uses it instead of downloading.
	Path string `json:"path,omitempty"`
	// Guides is the release with the agent guides the CLI's upstream ships
	// (<name>-guides.json.gz, scripts/publish-oa-cli.sh guides), read through
	// the oa_guide tool; empty for lark-cli, which embeds its own.
	Guides string `json:"guides,omitempty"`
}

type oaCLIConfig struct {
	Dir   string      `json:"dir"`
	OS    string      `json:"os"`
	Arch  string      `json:"arch"`
	DWS   oaCLISource `json:"dws"`
	Lark  oaCLISource `json:"lark"`
	WeCom oaCLISource `json:"wecom"`
	TMeet oaCLISource `json:"tmeet"`
}

func currentOACLIConfig() oaCLIConfig {
	osName, archName := runtimeOSArch()
	return oaCLIConfig{
		Dir:  oaCLIDir(),
		OS:   osName,
		Arch: archName,
		DWS: oaCLISource{
			Version: dwsVersion,
			BaseURL: oaCLIBase("dws-v" + dwsVersion),
			Guides:  oaCLIBase("dws-guides-v" + dwsVersion),
			Path:    strings.TrimSpace(os.Getenv("QIAO_DWS_PATH")),
		},
		Lark: oaCLISource{
			Version: larkCLIVersion,
			BaseURL: oaCLIBase("lark-cli-v" + larkCLIVersion),
			Path:    strings.TrimSpace(os.Getenv("QIAO_LARK_CLI_PATH")),
		},
		WeCom: oaCLISource{
			Version: wecomCLIVersion,
			BaseURL: oaCLIBase("wecom-cli-v" + wecomCLIVersion),
			Guides:  oaCLIBase("wecom-cli-guides-v" + wecomCLIVersion),
			Path:    strings.TrimSpace(os.Getenv("QIAO_WECOM_CLI_PATH")),
		},
		TMeet: oaCLISource{
			Version: tmeetVersion,
			BaseURL: oaCLIBase("tmeet-v" + tmeetVersion),
			Guides:  oaCLIBase("tmeet-guides-v" + tmeetVersion),
			Path:    strings.TrimSpace(os.Getenv("QIAO_TMEET_PATH")),
		},
	}
}

// oaCLIEnv hands the connectors row where to download and keep the CLIs
// (QIAO_OA_CLI, read by plugins/dsh-qiao-connectors).
func oaCLIEnv() []string {
	b, err := json.Marshal(currentOACLIConfig())
	if err != nil {
		return nil
	}
	return []string{"QIAO_OA_CLI=" + string(b)}
}
