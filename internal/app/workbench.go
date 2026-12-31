package app

import (
	"os"
	"path/filepath"
	"strings"
)

// workbenchDir is where the workbench plugin (dsh-qiao-workbench) keeps what
// every account and workspace on this computer shares: installed cloud
// workbenches (packs/), their downloaded dependencies (runtime/: OpenFilm,
// headless Chromium, hundreds of MB), the catalog cache, workbenches the user
// made (user/), which of those they trusted, and the checked copies the
// plugin runs from (run/). One per Qiao, not per dsh home: dsh homes are per
// account and workspace (workspace.go), and switching workspace must not
// download 500 MB again (user 12-10). Under localDataDir(): ~/Library/
// Application Support/Qiao/workbench on macOS, %LOCALAPPDATA%\Qiao\workbench
// on Windows. QIAO_WORKBENCH_DIR overrides it (tests).
func workbenchDir() string {
	if d := strings.TrimSpace(os.Getenv("QIAO_WORKBENCH_DIR")); d != "" {
		return d
	}
	return filepath.Join(localDataDir(), "workbench")
}
