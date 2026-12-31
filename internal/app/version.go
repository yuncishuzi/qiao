package app

import "strings"

// The shell and the dsh runtime version independently. app.version moves when
// the shell changes; dsh.version pins the runtime this build was verified
// with, and the shell runs and downloads exactly that version (see
// pinnedDSHVersion). Moving to a new dsh means bumping dsh.version after
// testing it, then shipping a client release.

var shellVersionFile string
var bundledDSHFile string

// Version overrides the shell product version. Release builds set it with
// -X qiao/internal/app.Version=$(cat app.version).
var Version string

// UpdateBaseURL hosts client-latest/client.json and the versioned client
// releases (<base>/v<version>/): the release download root of the public
// qiao-releases CNB repo, one release per tag. Release builds set it with
// -X qiao/internal/app.UpdateBaseURL=...; dev builds leave it empty.
var UpdateBaseURL string

// RuntimeBaseURL hosts Qiao's verified runtimes, one directory per version
// (<base>/v<version>/dsh-runtime-<os>-<arch>.zip plus SHA256SUMS): the release
// download root of the qiao-runtime CNB repo, one release per tag v<version>.
// Release builds set it with -X qiao/internal/app.RuntimeBaseURL=...;
// scripts/publish-runtime.sh fills it.
var RuntimeBaseURL string

// SetEmbeddedVersions injects the root app.version / dsh.version files.
func SetEmbeddedVersions(shell, dsh string) {
	shellVersionFile = shell
	bundledDSHFile = dsh
}

func shellVersion() string {
	if v := strings.TrimSpace(Version); v != "" {
		return v
	}
	return strings.TrimSpace(shellVersionFile)
}

func bundledDSHVersion() string {
	return strings.TrimSpace(bundledDSHFile)
}
