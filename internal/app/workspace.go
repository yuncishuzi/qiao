package app

// The local session. This edition has no account and no sign-in: one dsh home
// on this computer holds the sessions, Bots, memory and settings. Models come
// from Settings → Custom models (dsh-qiao-custom-models).

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// localID is the directory name and workspace id of the one local home.
const localID = "local"

type sessionState struct{}

var session sessionState

// home is the dsh home: DSH_HOME when set (development), else
// <user data>/accounts/local/local.
func (sessionState) home() string {
	if base := strings.TrimSpace(os.Getenv("DSH_HOME")); base != "" {
		return expandHomePath(base)
	}
	return filepath.Join(userDataDir("accounts"), localID, localID)
}

// env returns the variables qiao.patch.yml and the plugins read.
func (sessionState) env() []string {
	account, _ := json.Marshal(map[string]string{
		"name": "", "workspace": "", "orgId": localID, "accountId": localID,
	})
	return []string{"QIAO_ACCOUNT=" + string(account)}
}

// lastWorkspaceHome is the home the shell reads its settings from before dsh
// has started.
func lastWorkspaceHome() string { return session.home() }

// homeOwnerFile marks whose home a folder is in a backup made by the
// commercial client. Backups, imports and restores never carry it.
const homeOwnerFile = ".qiao-owner"

// orgIDPattern bounds what may become a directory name.
var orgIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func validOrgID(id string) bool { return orgIDPattern.MatchString(id) }
