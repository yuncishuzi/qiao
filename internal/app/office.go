package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// The Office component is the payload dsh's Office skills need beyond the dsh
// runtime: a standalone Python with python-docx, python-pptx, openpyxl and
// pandas (primary-runtime/). The runtime already carries Node, LibreOffice Kit
// for rendering, PDF export and recalculation, and (since dsh 0.2.2) the skill
// instructions; office-skills/ in zips built before that is not read. scripts/build-office-runtime.sh builds one zip per
// platform with enterprise-harness's primary-runtime builder (--python-only),
// and scripts/publish-office.sh publishes them as release office-v<version>
// of the qiao-runtime repo, next to the dsh runtimes.

// officeVersion pins the Office component this build downloads. Bump it after
// publishing a new office-v<version> release. 2 (12-14): adds pypdf, which dsh
// 0.3.0's office skill says the bundled Python has (version 1 had none, and
// the Office test's PDF read failed on it).
const officeVersion = "2"

const officeDirName = "office"

func officeDir() string {
	if d := strings.TrimSpace(os.Getenv("QIAO_OFFICE_DIR")); d != "" {
		return d
	}
	return installDirPath(officeDirName)
}

func officeAssetName() string {
	osName, archName := runtimeOSArch()
	// .tar.zst since 2026-12-14 (archive_zst.go); office-v2 has it beside the zip.
	return "office-runtime-" + osName + "-" + archName + archiveZstSuffix
}

// officeBase is the release directory holding the Office zips: QIAO_OFFICE_BASE_URL
// when set (dev and tests), else <RuntimeBaseURL>/office-v<officeVersion>.
// Dev builds have no RuntimeBaseURL and so skip the download.
func officeBase() string {
	if u := strings.TrimSpace(os.Getenv("QIAO_OFFICE_BASE_URL")); u != "" {
		return strings.TrimRight(u, "/")
	}
	base := strings.TrimRight(strings.TrimSpace(RuntimeBaseURL), "/")
	if base == "" {
		return ""
	}
	return base + "/office-v" + officeVersion
}

func officePython(root string) string {
	deps := filepath.Join(root, "primary-runtime", "dependencies", "python")
	if runtime.GOOS == "windows" {
		return filepath.Join(deps, "python.exe")
	}
	return filepath.Join(deps, "bin", "python3")
}

// checkOffice reports what is wrong with the Office tree at root, or nil when
// it is the pinned version and has the files dsh's Office rows read.
func checkOffice(root string) error {
	if unpackingUnfinished(root) {
		return errors.New("office component did not finish unpacking")
	}
	b, err := os.ReadFile(filepath.Join(root, "VERSION"))
	if err != nil {
		return fmt.Errorf("office component has no VERSION: %w", err)
	}
	if got := strings.TrimSpace(string(b)); got != officeVersion {
		return fmt.Errorf("office component is version %s, not the pinned %s", got, officeVersion)
	}
	for _, path := range []string{
		filepath.Join(root, "primary-runtime", "runtime.json"),
		officePython(root),
	} {
		if fi, err := os.Stat(path); err != nil || fi.IsDir() {
			return fmt.Errorf("office component is missing %s", path)
		}
	}
	return nil
}

// officeUsable: only the pinned version is used (officeReady), so an older
// tree is not worth keeping while the new one unpacks.
func officeUsable(root string) bool { return checkOffice(root) == nil }

// ensureOffice installs the pinned Office component when it is missing or
// stale, reporting "Installing the Office component" on the prep screen. It
// only runs for the downloaded or bundled runtime, whose Node the Office
// skills use (officeEnv). A failure is returned for logging; dsh still starts,
// without the Office skills, and the next launch tries again.
func ensureOffice(ctx context.Context, onPrep PrepReporter, src resolvedDSH) error {
	if src.Kind != sourceCache && src.Kind != sourceBundled {
		return nil
	}
	if checkOffice(officeDir()) == nil {
		return nil
	}
	// One install at a time, joined by later callers (componentFetches).
	return componentFetches.do(ctx, "office", onPrep, func(report PrepReporter) error {
		return ensureOfficeNow(ctx, report, src)
	})
}

func ensureOfficeNow(ctx context.Context, onPrep PrepReporter, src resolvedDSH) error {
	if src.Kind != sourceCache && src.Kind != sourceBundled {
		return nil
	}
	root := officeDir()
	if checkOffice(root) == nil {
		return nil
	}
	base := officeBase()
	if base == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(root), 0o755); err != nil {
		return err
	}
	return installZip(ctx, onPrep, base, officeAssetName(), root, prepLabels{currentUI().DownloadingOffice, currentUI().InstallingOffice}, officeUsable, checkOffice)
}

// officeEnv points dsh's workspace-dependencies and skill-office rows (the web
// profile's, patched in qiao.patch.yml) at the installed Office component, or
// returns nothing when it is not installed, which leaves the rows disabled.
// The skills are dsh's packaged ones; the component's office-skills/ are no
// longer read (dsh 0.2.2 replaced the render/export skills with tools).
// Rendering is dsh's office-kit row, which loads LibreOffice Kit from the
// runtime itself; DSH_BUNDLED_OFFICE_CLI is "" when the runtime has no Kit, so
// the extension page can say rendering is off.
func officeEnv(src resolvedDSH) []string {
	if officeReady(src) != nil {
		return nil
	}
	root := officeDir()
	dropStaleOfficeSkills(root)
	env := []string{
		"DSH_BUNDLED_PRIMARY_RUNTIME=" + filepath.Join(root, "primary-runtime"),
	}
	kit := filepath.Join(src.Path, "node_modules", "@deepseek-ai", "libreoffice-kit", "lib", "cli.js")
	if _, err := os.Stat(kit); errors.Is(err, os.ErrNotExist) {
		env = append(env, "DSH_BUNDLED_OFFICE_CLI=")
	}
	return env
}

// dropStaleOfficeSkills removes the office-skills/ folder that officeVersion 1
// zips still carry (dsh 0.2.1's office-docx/pptx/xlsx, export-pdf, render,
// recalculate). Nothing reads it, but an agent asked which Office skills it
// has found it with ls and listed those seven instead of the office and
// office-tools skills it really has (12-14, dsh 0.3.0 preview). checkOffice
// does not look at it, so removing it leaves the component installed.
func dropStaleOfficeSkills(root string) {
	stale := filepath.Join(root, "office-skills")
	if _, err := os.Stat(stale); err != nil {
		return
	}
	if err := os.RemoveAll(stale); err != nil {
		log.Printf("office: could not remove the unused %s: %v", stale, err)
	}
}

// withOfficePython makes a bare `python` in the Bots' shell work, on Windows
// only (rule-pack design §20.3 H2, 2026-12-12). dsh's workspace-dependencies
// row hands the interpreter's path to the Office skills but leaves PATH alone,
// so a bare `python` in the Bots' PowerShell hit the Microsoft Store stub
// (about 30 times in two customer exports), and Python wrote its pipes in the
// ANSI code page (GBK), so Chinese printed by `python -c` came back garbled or
// raised UnicodeEncodeError. The shell commands inherit dsh's environment, so
// the launch env is where this goes, and only when the user has no Python of
// their own (no python.exe, python.bat or py.exe on PATH outside
// \Microsoft\WindowsApps\, where the Store's stub lives):
//   - the Office component's Python goes first on PATH;
//   - PYTHONUTF8=1 and PYTHONIOENCODING=utf-8 are added, unless the user set
//     them.
//
// A user with their own Python keeps PATH and both variables as they are: it
// may carry packages (python-docx and the like) the Bots already use. macOS and
// Linux keep their own python3. Nothing changes when the component is not
// ready.
func withOfficePython(env []string, goos string, src resolvedDSH) []string {
	return withOfficePythonAt(env, goos, src, fileExists)
}

func withOfficePythonAt(env []string, goos string, src resolvedDSH, exists func(string) bool) []string {
	if goos != "windows" || officeReady(src) != nil || userHasPython(envValue(env, "PATH"), exists) {
		return env
	}
	out := append([]string{}, env...)
	for _, kv := range []string{"PYTHONUTF8=1", "PYTHONIOENCODING=utf-8"} {
		key, _, _ := strings.Cut(kv, "=")
		if !envHas(out, key) {
			out = append(out, kv)
		}
	}
	return prependPATH(out, filepath.Join(officeDir(), "primary-runtime", "dependencies", "python"))
}

// userPythonNames are what tells of a Python the user installed: the
// interpreter or a python.bat shim (pyenv-win and the like). Not the py launcher:
// python.org installs it alone by default, and bare `python` then still hits the Store stub.
var userPythonNames = []string{"python.exe", "python.bat"}

// userHasPython reports whether a Windows PATH has a Python of the user's own:
// one of userPythonNames in a folder that is not the Store's WindowsApps.
func userHasPython(path string, exists func(string) bool) bool {
	for _, dir := range splitPATH(path) {
		dir = strings.Trim(strings.TrimSpace(dir), `"`)
		if dir == "" || isStoreDir(dir) {
			continue
		}
		for _, name := range userPythonNames {
			if exists(strings.TrimRight(dir, `\/`) + `\` + name) {
				return true
			}
		}
	}
	return false
}

// isStoreDir reports whether a folder is the Microsoft Store's app execution
// aliases (...\Microsoft\WindowsApps), where python.exe is a placeholder.
func isStoreDir(dir string) bool {
	d := strings.TrimRight(strings.ToLower(strings.ReplaceAll(dir, "/", `\`)), `\`)
	return strings.HasSuffix(d, `\microsoft\windowsapps`) || strings.Contains(d, `\microsoft\windowsapps\`)
}

func envHas(env []string, key string) bool {
	for _, e := range env {
		k, _, _ := strings.Cut(e, "=")
		if strings.EqualFold(k, key) {
			return true
		}
	}
	return false
}

func envValue(env []string, key string) string {
	for _, e := range env {
		k, v, _ := strings.Cut(e, "=")
		if strings.EqualFold(k, key) {
			return v
		}
	}
	return ""
}

func fileExists(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && !fi.IsDir()
}

// envHasOffice reports whether a launch env carries the Office rows
// (officeEnv), i.e. whether that dsh loaded the component.
func envHasOffice(env []string) bool {
	for _, kv := range env {
		if strings.HasPrefix(kv, "DSH_BUNDLED_PRIMARY_RUNTIME=") {
			return true
		}
	}
	return false
}

// officeStatus is how the last Office install attempt ended, written next to
// the component so the extension page can say why Office is not ready: a
// release build on Windows has no console, and before this the only trace was
// a log line nobody could read.
type officeStatus struct {
	Ready bool   `json:"ready"`
	Error string `json:"error,omitempty"`
	// External names the dsh Qiao is running instead of its own (DSH_EXE, or
	// one on PATH): the Office component is disabled on purpose then, so the
	// row explains that instead of offering a retry that cannot help.
	External string `json:"external,omitempty"`
	// Installing: an install is under way (in the background after the
	// launch, or a retry). Not an error: the page shows progress, no dot.
	Installing bool `json:"installing,omitempty"`
	// Waiting says why an installed component is not enabled yet although
	// the user asked (立即启用): "busy", a session is running; the restart
	// comes when it ends (office_enable.go).
	Waiting string `json:"waiting,omitempty"`
	At      string `json:"at,omitempty"`
}

// officeStatusFile is where that outcome lives: QIAO_OFFICE_STATUS_FILE (tests,
// dev), else next to the component in <installDir>/office-status.json. Passed to
// dsh as QIAO_OFFICE_STATUS_FILE (shim.go), read by dsh-qiao-extensions.
func officeStatusFile() string {
	if p := strings.TrimSpace(os.Getenv("QIAO_OFFICE_STATUS_FILE")); p != "" {
		return p
	}
	return installDirPath("office-status.json")
}

func writeOfficeStatus(st officeStatus) {
	// Nanoseconds: the page tells a retry's outcome from the status before
	// it by At, and an instant retry (component already there) lands in the
	// same second.
	st.At = time.Now().UTC().Format(time.RFC3339Nano)
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	path := officeStatusFile()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		log.Printf("office status: %v", err)
		return
	}
	// Atomic: the extension page reads this file every 1.5 seconds while a
	// retry runs, and half a JSON document would read as "no attempt".
	if err := writeFileAtomic(path, string(append(b, '\n')), 0o644); err != nil {
		log.Printf("office status: %v", err)
	}
}

// readOfficeStatus reads the last outcome; a missing or unreadable file is the
// same as "no attempt recorded".
func readOfficeStatus(path string) officeStatus {
	var st officeStatus
	if strings.TrimSpace(path) == "" {
		return st
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return officeStatus{}
	}
	if err := json.Unmarshal(b, &st); err != nil {
		return officeStatus{}
	}
	return st
}

// officeReady reports whether this launch can use the Office skills, with the
// reason when it cannot: the same checks officeEnv makes, so the status the
// extension page shows cannot drift from what dsh was actually given.
// externalDSHName is how the row names the dsh Qiao did not install itself.
func externalDSHName(src resolvedDSH) string {
	if p := strings.TrimSpace(src.Path); p != "" {
		return p
	}
	return "路径没记下来"
}

func officeSourceOK(src resolvedDSH) bool {
	return src.Kind == sourceCache || src.Kind == sourceBundled
}

func officeReady(src resolvedDSH) error {
	if !officeSourceOK(src) {
		return fmt.Errorf("当前用的是外部的 dsh（%s），Qiao 的 Office 组件不启用", externalDSHName(src))
	}
	if err := checkOffice(officeDir()); err != nil {
		return err
	}
	node := filepath.Join(src.Path, bundledNodeName())
	if fi, err := os.Stat(node); err != nil || fi.IsDir() {
		return fmt.Errorf("dsh 运行时里没有 %s，Office 技能用不了", bundledNodeName())
	}
	return nil
}

// recordOfficeAttempt stores and logs how this launch's Office install ended,
// including the silent cases ensureOffice passes over (a build with no
// download address, a dsh that is not Qiao's own): those are exactly what
// looked like "Office 组件没准备好，重启也不动" on Windows.
func recordOfficeAttempt(src resolvedDSH, attempt error) string {
	reason := officeReady(src)
	if reason == nil {
		writeOfficeStatus(officeStatus{Ready: true})
		// Landed while a dsh without it runs (a background install, a
		// retry): that dsh is restarted once idle (office_enable.go).
		officeEnable.poke(false)
		return ""
	}
	msg := reason.Error()
	// Nothing to download from is the blunter fact, but only while the
	// component is actually missing: with the tree in place the kind or the
	// runtime's node is the real reason.
	if attempt != nil {
		msg = attempt.Error()
	} else if officeBase() == "" && officeSourceOK(src) && checkOffice(officeDir()) != nil {
		msg = "这个构建没有 Office 组件的下载地址（没有设置服务端地址），下载不了"
	}
	log.Printf("office component: %s", msg)
	st := officeStatus{Ready: false, Error: msg}
	if !officeSourceOK(src) {
		st.External = externalDSHName(src)
	}
	writeOfficeStatus(st)
	return msg
}

var (
	officeLaunchMu sync.Mutex
	// officeLaunch is the launch running now, so the extension page's 重试 can
	// install for it without waiting for the next start.
	officeLaunch *resolvedDSH
	// officeInstallMu keeps the launch-time install and a retry apart: both
	// unpack into the same dest.tmp and would delete each other's tree.
	officeInstallMu sync.Mutex
)

func rememberOfficeLaunch(r resolvedDSH) {
	officeLaunchMu.Lock()
	copied := r
	officeLaunch = &copied
	officeLaunchMu.Unlock()
}

// retryOfficeInstall installs the Office component again for the launch that
// is running (the 重试 button on the extension page) and records the outcome.
// This launch's skills stay as they are: the page says a restart enables them.
func retryOfficeInstall() {
	officeLaunchMu.Lock()
	src := officeLaunch
	officeLaunchMu.Unlock()
	if src == nil {
		writeOfficeStatus(officeStatus{Ready: false, Error: "还没有启动过 dsh：重启 Qiao 会自己再装一次"})
		return
	}
	if !officeSourceOK(*src) {
		// The component is off on purpose here; reinstalling changes nothing.
		recordOfficeAttempt(*src, nil)
		return
	}
	if checkOffice(officeDir()) == nil {
		// Already on disk (a background install finished): nothing to
		// reinstall. Record it, which also gets the restart going that
		// enables it, so the click is never a no-op.
		recordOfficeAttempt(*src, nil)
		return
	}
	if !officeInstallMu.TryLock() {
		// One install is already running; its outcome is what the page
		// polls. Say so, so the row shows progress rather than nothing.
		log.Printf("office component: 已经在装，这次重试跳过")
		if !componentFetches.running("office") && !officeQueued.Load() {
			return
		}
		writeOfficeStatus(officeStatus{Installing: true})
		return
	}
	writeOfficeStatus(officeStatus{Installing: true})
	go func() {
		defer officeInstallMu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer cancel()
		recordOfficeAttempt(*src, ensureOffice(ctx, nil, *src))
	}()
}
