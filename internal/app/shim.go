package app

import (
	"bytes"
	"errors"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// shimMarker tags the dsh shim Qiao writes and may overwrite. dsh-go's shim is
// only recognised as "not a global dsh install"; Qiao never overwrites it.
const (
	shimMarker      = "qiao-shim"
	dshGoShimMarker = "dsh-go-shim"
)

var persistShimPATH = persistShimPATHImpl

func dshGoDir() string {
	cfg, err := os.UserConfigDir()
	if err != nil {
		return filepath.Join(os.TempDir(), appDataDirName())
	}
	return filepath.Join(cfg, appDataDirName())
}

func dshGoBinDir() string {
	if d := strings.TrimSpace(os.Getenv("DSH_BIN_DIR")); d != "" {
		return d
	}
	return installDirPath("bin")
}

func ensureDSHShim(root string) error {
	if !runtimeLooksValid(root) {
		return errors.New("runtime is missing node or @deepseek-ai/dsh")
	}
	dir := dshGoBinDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	node := filepath.Join(root, bundledNodeName())
	if err := writeDSHShim(dir, node, dshBinJS(root)); err != nil {
		return err
	}
	// A test build (flavor.go) leaves the user's dsh command to the release
	// app: ~/.local/bin/dsh keeps pointing at its shim.
	if os.Getenv("DSH_SKIP_LOGIN_PATH") == "" && !isTestFlavor() {
		persistShimPATHInBackground(dir)
	}
	os.Setenv("PATH", mergePATH(os.Getenv("PATH"), dir))
	return nil
}

// shimPATHMu keeps persistShimPATH calls one at a time (each reads, changes
// and writes the user's PATH); shimPATHDone holds the folders already put on
// it in this run, so a dsh restart does not do it again.
var (
	shimPATHMu   sync.Mutex
	shimPATHDone = map[string]bool{}
	// shimPATHWG lets tests wait for the background call.
	shimPATHWG sync.WaitGroup
)

// persistShimPATHInBackground puts the shim folder on the user's PATH (for
// terminals opened later) off dsh's start (2026-12-01). On Windows a change
// to PATH is announced with a WM_SETTINGCHANGE broadcast to every top-level
// window, each given up to 5 s to answer (broadcastEnvironment): the first
// start after an install, the one start where PATH does change, sat ~5 s
// between "dsh runtime:" and "dsh started" while Qiao's own new windows were
// still busy. dsh does not need it: launchEnv puts the folder on the PATH dsh
// gets, and os.Setenv in ensureDSHShim on this process's.
func persistShimPATHInBackground(dir string) {
	shimPATHWG.Add(1)
	go func() {
		defer shimPATHWG.Done()
		shimPATHMu.Lock()
		defer shimPATHMu.Unlock()
		if shimPATHDone[dir] {
			return
		}
		began := time.Now()
		if err := persistShimPATH(dir); err != nil {
			log.Printf("dsh shim PATH: %v", err)
			return
		}
		shimPATHDone[dir] = true
		if d := time.Since(began); d >= launchEnvSlow {
			log.Printf("dsh shim PATH: updated in %s, off dsh's start", fmtStepDuration(d))
		}
	}()
}

// writeDSHShim writes the shim only when it differs from what is there: a
// rewrite on every start is one more new file for security software to scan.
func writeDSHShim(dir, node, binjs string) error {
	path, body, mode := filepath.Join(dir, "dsh"), unixShimBody(node, binjs), os.FileMode(0o755)
	if runtime.GOOS == "windows" {
		path, body, mode = filepath.Join(dir, "dsh.cmd"), windowsShimBodyIn(dir, node, binjs), 0o644
	}
	if b, err := os.ReadFile(path); err == nil && string(b) == body {
		// Windows has no execute bit to check (a file reads back as 0666).
		if fi, err := os.Stat(path); err == nil && (runtime.GOOS == "windows" || fi.Mode().Perm() == mode.Perm()) {
			return nil
		}
	}
	return writeFileAtomic(path, body, mode)
}

func unixShimBody(node, binjs string) string {
	return "#!/bin/sh\n# " + shimMarker + "\nexec " + shQuote(node) + " " + shQuote(binjs) + " \"$@\"\n"
}

func windowsShimBody(node, binjs string) string {
	return windowsShimBodyIn("", node, binjs)
}

// windowsShimBodyIn is the dsh.cmd written into shimDir (install\bin).
func windowsShimBodyIn(shimDir, node, binjs string) string {
	return "@echo off\r\nREM " + shimMarker + "\r\n" + cmdQuote(cmdPathFrom(shimDir, node)) + " " + cmdQuote(cmdPathFrom(shimDir, binjs)) + " %*\r\n"
}

// cmdPathFrom is cmdPath, except that a path still not plain ASCII after it
// (an install folder picked at first install, D:\软件\Qiao, is under no
// profile variable) is written relative to the shim's own folder: %~dp0 is
// expanded by cmd from the UTF-16 path it started the file from, so it
// survives the OEM code page. The runtime sits next to bin in the install
// folder.
func cmdPathFrom(shimDir, p string) string {
	out := cmdPath(p)
	if shimDir == "" || isASCII(out) {
		return out
	}
	rel, err := filepath.Rel(filepath.Dir(shimDir), p)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) || !isASCII(rel) {
		return out
	}
	return `%~dp0..\` + strings.ReplaceAll(strings.ReplaceAll(rel, "/", `\`), "%", "%%")
}

// cmdPath writes a path for a .cmd file. cmd.exe reads batch files in the OEM
// code page (936 on Chinese Windows), so a UTF-8 C:\Users\<中文用户名>\...
// written literally turns into mojibake (2026-11-16, same bug as the update
// script). The user-profile part is written as %LOCALAPPDATA%, %APPDATA% or
// %USERPROFILE%, which cmd expands from its UTF-16 environment; the rest is
// Qiao's own ASCII directories. A literal % is doubled.
func cmdPath(p string) string {
	best, bestName := "", ""
	for _, name := range []string{"LOCALAPPDATA", "APPDATA", "USERPROFILE"} {
		v := strings.TrimRight(os.Getenv(name), `\/`)
		if v == "" || len(v) <= len(best) || len(p) <= len(v) {
			continue
		}
		if strings.EqualFold(p[:len(v)], v) && (p[len(v)] == '\\' || p[len(v)] == '/') {
			best, bestName = v, name
		}
	}
	if bestName == "" {
		return strings.ReplaceAll(p, "%", "%%")
	}
	return "%" + bestName + "%" + strings.ReplaceAll(p[len(best):], "%", "%%")
}

func shQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func cmdQuote(s string) string {
	return `"` + strings.ReplaceAll(s, `"`, `""`) + `"`
}

func writeFileAtomic(path, body string, mode os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(body), mode); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func isDSHGoShim(path string) bool {
	if path == "" {
		return false
	}
	if sameFilePath(filepath.Dir(path), dshGoBinDir()) {
		return true
	}
	return hasShimMarker(path) || fileContains(path, dshGoShimMarker)
}

func fileContains(path, marker string) bool {
	b, err := os.ReadFile(path)
	return err == nil && bytes.Contains(b, []byte(marker))
}

func hasShimMarker(path string) bool {
	return fileContains(path, shimMarker)
}

func sameFilePath(a, b string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	if a == b {
		return true
	}
	return runtime.GOOS == "windows" && strings.EqualFold(a, b)
}

func pathHasDir(path, dir string) bool {
	want := filepath.Clean(dir)
	for _, p := range splitPATH(path) {
		if p == "" {
			continue
		}
		got := filepath.Clean(p)
		if got == want || (runtime.GOOS == "windows" && strings.EqualFold(got, want)) {
			return true
		}
	}
	return false
}

func appendUserPATH(path, dir string) (string, bool) {
	if pathHasDir(path, dir) {
		return path, false
	}
	if path == "" {
		return dir, true
	}
	return path + string(os.PathListSeparator) + dir, true
}

// replaceUserPATH swaps the old shim folder for the new one when PATH has
// the old one (a migration moved it); it leaves PATH alone otherwise.
func replaceUserPATH(path, oldDir, newDir string) (string, bool) {
	if !pathHasDir(path, oldDir) {
		return path, false
	}
	next, _ := removeUserPATH(path, oldDir)
	next, _ = appendUserPATH(next, newDir)
	return next, true
}

func removeUserPATH(path, dir string) (string, bool) {
	want := filepath.Clean(dir)
	var keep []string
	changed := false
	for _, p := range splitPATH(path) {
		if p == "" {
			continue
		}
		got := filepath.Clean(p)
		if got == want || (runtime.GOOS == "windows" && strings.EqualFold(got, want)) {
			changed = true
			continue
		}
		keep = append(keep, p)
	}
	if !changed {
		return path, false
	}
	return strings.Join(keep, string(os.PathListSeparator)), true
}

func launchEnv(home string, src resolvedDSH) []string {
	// Timed in parts, logged only when slow (launchEnvSlow): the dsh start
	// steps line has this as one "env" figure.
	steps := newLaunchSteps(nil)
	defer func() {
		if steps.last.Sub(steps.began) >= launchEnvSlow {
			log.Printf("dsh env steps: %s", steps.line())
		}
	}()
	env := append(withoutSSHSession(withoutNodeOptions(os.Environ())), "DSH_HOME="+home, "QIAO_VERSION="+shellVersion())
	// The community edition has no platform account. These two, left in the user's own environment, would
	// wake the plugins' platform requests, so they never reach dsh.
	env = withoutKeys(env, []string{"KB_BASE_URL", "KB_API_KEY"})
	// A test build (flavor.go): 「测试版」 after the version on the About
	// page, and the app's own name for dsh-qiao-desktop (its windows are the
	// host's, not another app's).
	env = withoutKeys(env, []string{"QIAO_FLAVOR_LABEL", "QIAO_APP_NAME"})
	if l := flavorLabel(); l != "" {
		env = append(env, "QIAO_FLAVOR_LABEL="+l, "QIAO_APP_NAME="+appDisplayName())
	}
	// Dev builds turn on the 「调试剧本」 model (qiao-devchat); release builds drop the switch (devtools.go).
	env = withDevTools(env, devToolsOn)
	// 「自动电脑操作」 on unless the user chose (cuadefault.go), release builds too (user 12-21).
	if err := defaultComputerUseOn(home); err != nil {
		log.Printf("computer use default: %v", err)
	}
	// Computer use (dsh-qiao-desktop, the quick box, the pointer): dev builds,
	// and release builds on macOS (devtools.go).
	env = withDesktopTools(env, desktopToolsOn)
	env = withCUAEffortStep(env, desktopToolsOn)
	// The text-reading helper and its models shipped inside the .app
	// (desktopsee.go); release builds take no other, dev builds may.
	env = withSeeHelper(env)
	// Dev builds: where the debug menu (dsh-qiao-devmenu) resizes and shoots the window (devhost_dev.go).
	env = append(env, devHostEnv()...)
	// Dev builds pointed at a working tree's plugins: dsh's hmr row watches it (devplugins.go).
	env = withDevPlugins(env, devPluginsDir())
	env = append(env, session.env()...)
	// Where qiao.log is, for feedback: the plugin puts it in the log ZIP it
	// sends with a feedback (dsh-qiao-kb/lib/host-log.js).
	env = append(env, "QIAO_LOG_DIR="+logDir())
	// Workbenches and their dependencies, shared by every account and workspace (workbench.go).
	env = append(env, "QIAO_WORKBENCH_DIR="+workbenchDir())
	env = append(env, officeEnv(src)...)
	// Windows: the Office Python first on PATH, in UTF-8 (office.go).
	env = withOfficePython(env, runtime.GOOS, src)
	// Why the Office component is not ready, for the extension page (office.go).
	env = append(env, "QIAO_OFFICE_STATUS_FILE="+officeStatusFile())
	env = append(env, dshPackageEnv(src)...)
	// The external browser: the CLI for browser-skill when it is on, and the
	// switch's live state for the 扩展 page (extbrowser.go).
	env = append(env, bskEnv()...)
	env = append(env, externalBrowserEnv()...)
	steps.mark("office+browser")
	// Where dsh-qiao-video downloads ffmpeg and yt-dlp from (video.go).
	env = append(env, videoEnv()...)
	env = append(env, oaCLIEnv()...)
	// Where dsh-qiao-browser's tools reach the sidebar browser (browser_agent.go).
	env = append(env, browserAgentEnv()...)
	// Where dsh-qiao-calendar's tools reach the system calendar (calendar_agent.go).
	env = append(env, calendarAgentEnv()...)
	// Where dsh-qiao-desktop sends the computer-use pointer's moves and words
	// (pointer_overlay.go; macOS, desktopToolsOn).
	env = append(env, pointerAgentEnv()...)
	// Where dsh-qiao-desktop takes what the quick box sends (quick.go; macOS,
	// desktopToolsOn).
	env = append(env, quickAgentEnv()...)
	// The account button reads it for "restart to update" (update.go).
	env = append(env, "QIAO_UPDATE_FILE="+updateReadyPath())
	// The About page's "check for updates" reads how its check went (updatecheck.go).
	env = append(env, "QIAO_UPDATE_CHECK_FILE="+updateCheckPath())
	// Forced update (dsh-qiao-account): only a build with an update channel
	// can update itself, so only it may be held at 「需要更新」. Dev and preview
	// builds (no UpdateBaseURL) never are.
	if UpdateBaseURL != "" {
		env = append(env, "QIAO_UPDATE_CHANNEL=1")
	}
	// Release notes for the staged update, the one just installed and the
	// recent versions (notes.go), shown by the account plugin.
	env = append(env, "QIAO_UPDATE_NOTES_FILE="+updateNotesPath())
	_ = updatedFromVersion() // records this launch's version before anything else can ask
	// 设置 → 通用 「开机时在后台启动」 reads the login entry's state (autostart.go).
	env = append(env, "QIAO_AUTOSTART_FILE="+autostartStatusPath())
	// 设置 → 快捷键 「快捷输入」 reads the quick box's key (quick_key.go).
	env = append(env, "QIAO_QUICK_KEY_FILE="+quickKeyStatusPath())
	// 设置 → 外观 「界面大小」, 「主题色」 and 「透明效果」 read the shell's prefs
	// (uizoom.go, palette.go, backdrop.go); a palette an older Qiao kept in this
	// home is adopted first.
	migratePalette(home)
	env = append(env, "QIAO_SHELL_PREFS_FILE="+shellPrefsPath())
	// The shell's key for dsh-qiao-account's /shell/busy (autostart_update.go).
	env = append(env, "QIAO_SHELL_SECRET="+shellSecret)
	steps.mark("rest")
	if src.Kind != sourceCache && src.Kind != sourceBundled {
		return env
	}
	root := src.Path
	if root == "" || !runtimeLooksValid(root) {
		return env
	}
	err := ensureDSHShim(root)
	steps.mark("shim")
	if err != nil {
		log.Printf("dsh shim: %v", err)
		return env
	}
	return prependPATH(env, dshGoBinDir(), root)
}

// launchEnvSlow is when launchEnv says what it spent its time on.
const launchEnvSlow = 200 * time.Millisecond

// withoutNodeOptions drops NODE_OPTIONS from the environment dsh inherits
// (2026-11-30): a broken one left on a user's machine (a --require of a file
// long gone) made every dsh start crash before it printed a line. Qiao passes
// what it wants node to load on the command line instead (startup-hook.mjs).
// NODE_EXTRA_CA_CERTS stays: company proxies need it.
func withoutNodeOptions(env []string) []string {
	out := make([]string, 0, len(env))
	for _, e := range env {
		k, _, _ := strings.Cut(e, "=")
		if strings.EqualFold(k, "NODE_OPTIONS") {
			continue
		}
		out = append(out, e)
	}
	return out
}

// withoutSSHSession drops the markers of the shell Qiao was started from
// (2026-12-03): dsh reads SSH_CONNECTION / SSH_TTY as "launched over SSH" and
// swaps the native folder chooser for its in-page browser, so a Qiao started
// from an ssh session answered 「添加文件夹」 with 「无法打开文件夹选择器」.
// Qiao is a desktop app with its own windows, whoever launched it.
// SSH_AUTH_SOCK stays: git over ssh needs the agent.
func withoutSSHSession(env []string) []string {
	out := make([]string, 0, len(env))
	for _, e := range env {
		k, _, _ := strings.Cut(e, "=")
		switch k {
		case "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT":
			continue
		}
		out = append(out, e)
	}
	return out
}

func prependPATH(env []string, dirs ...string) []string {
	path := ""
	out := make([]string, 0, len(env)+1)
	for _, e := range env {
		k, v, ok := strings.Cut(e, "=")
		if ok && strings.EqualFold(k, "PATH") {
			path = v
			continue
		}
		out = append(out, e)
	}
	parts := append(append([]string{}, dirs...), path)
	return append(out, "PATH="+mergePATH(parts...))
}
