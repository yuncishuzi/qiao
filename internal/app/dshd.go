package app

// DSH supervises one DeepSeek Harness process tree.

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultRepo = "~/Desktop/deepseek-harness"
	// maxRestarts: launches in a row that never come up before the recover
	// card; a launch that came up starts the count again.
	maxRestarts = 5
	// maxReadyCrashes: a dsh that came up and then exited on its own this
	// many times within readyCrashWindow gets the recover card instead of
	// another restart.
	maxReadyCrashes  = 5
	readyCrashWindow = 10 * time.Minute
)

// How long the supervisor waits before starting dsh again: restartDelay
// after a launch that never came up; after a dsh that came up and exited,
// readyRestartDelay doubled for each such exit in readyCrashWindow, up to
// readyRestartMaxDelay: 1, 2, 4, 8 s in practice, since the fifth exit gets
// the recover card instead (the cap only bounds a longer readyCrashWindow
// count). Close and killCurrent cut the wait short (DSH.wake). Variables
// for the tests.
var (
	restartDelay         = time.Second
	readyRestartDelay    = time.Second
	readyRestartMaxDelay = 16 * time.Second
)

var (
	dshURLLine = regexp.MustCompile(`dsh web: (https?://\S+)`)
	lookPath   = exec.LookPath
	errNoDSH   = errors.New("no dsh available")
)

type dshSourceKind string

const (
	sourceManual  dshSourceKind = "manual"
	sourcePath    dshSourceKind = "path"
	sourceCache   dshSourceKind = "cache"
	sourceBundled dshSourceKind = "bundled"
	sourceRepo    dshSourceKind = "repo"
	sourceNpx     dshSourceKind = "npx"
)

type resolvedDSH struct {
	Argv []string
	Kind dshSourceKind
	Path string
}

func parseDSHWebURL(line string) (string, bool) {
	m := dshURLLine.FindStringSubmatch(line)
	if m == nil {
		return "", false
	}
	raw := strings.TrimRight(m[1], ".,;)")
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", false
	}
	if u.Query().Get("token") == "" {
		return "", false
	}
	return u.String(), true
}

// DSH supervises one dsh process tree.
type DSH struct {
	mu      sync.Mutex
	cmd     *exec.Cmd
	closed  bool
	onReady func(url string)
	config  DSHConfig
	source  resolvedDSH
	lastURL string
	tail    []string // the current launch's last output lines, redacted
	// exitCode is the last launch's exit code (-1: unknown); exitHow says how
	// it ended when the code does not (a signal), exitAfter how long it ran,
	// exitReports the crash reports it left (dshwatch.go).
	exitCode    int
	exitHow     string
	exitAfter   time.Duration
	exitReports []string
	// wake cuts the supervisor's wait between launches short: Close and
	// killCurrent signal it (buffered, one pending at most).
	wake chan struct{}
	// restartAsked: Qiao itself ended the running dsh to start it again
	// (killCurrent), so its exit is not a crash.
	restartAsked bool
	// officeMu guards officeDone: the dsh whose Office install this supervisor
	// already attempted, so a start does not try (and log) it twice.
	officeMu   sync.Mutex
	officeDone string
	// officeLoaded: the running launch got the Office skills in its env;
	// up: that launch announced its address and has not exited. The
	// Office waiter (office_enable.go) restarts an up dsh without them.
	officeLoaded atomic.Bool
	up           atomic.Bool
	// The startup pack (startuppack.go), touched by the supervisor goroutine
	// only. packUsed: the identity of the pack the last launch ran with ("":
	// none). packOff: a launch with it did not come up, so this run starts
	// without it; packSuspect is that pack, marked bad once a launch without it
	// does come up (then it was the pack, not something else).
	packUsed    string
	packOff     bool
	packSuspect string
	// steps times the launch under way (launchsteps.go); supervisor
	// goroutine only, nil between launches.
	steps *launchSteps
}

// DSHConfig holds the resolved launch configuration.
type DSHConfig struct {
	Command []string
	// Home pins the dsh home (tests); empty means the signed-in workspace's
	// (sessionState.home), read at every launch.
	Home   string
	OnPrep PrepReporter
	// AfterResolve runs once the launch command is known, before the first
	// process start. The shell uses it to check for updates on the prep page.
	AfterResolve func(context.Context, *DSH)
}

func expandHomePath(path string) string {
	if path == "~" {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			return path
		}
		return home
	}
	if strings.HasPrefix(path, "~/") || strings.HasPrefix(path, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			return path
		}
		return filepath.Join(home, path[2:])
	}
	return path
}

func webFlags() []string {
	return []string{"--profile", "web", "--patch", launchPatchPath(), "--no-open", "--port", "0"}
}

func dshBinJS(root string) string {
	return filepath.Join(root, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js")
}

func bundledNodeName() string {
	if runtime.GOOS == "windows" {
		return "node.exe"
	}
	return "node"
}

func runtimeRoots() []string {
	var roots []string
	exe, err := os.Executable()
	if err == nil {
		exeDir := filepath.Dir(exe)
		roots = append(roots,
			filepath.Join(exeDir, "..", "Resources", "dsh-runtime"),
			filepath.Join(exeDir, "dsh-runtime"),
		)
	}
	if wd, err := os.Getwd(); err == nil {
		roots = append(roots, filepath.Join(wd, "vendor", "dsh"))
	}
	return roots
}

func bundledRuntime() (string, []string, error) {
	for _, root := range runtimeRoots() {
		if runtimeLooksValid(root) {
			return root, runtimeNodeCommand(root), nil
		}
	}
	return "", nil, errors.New("no bundled node + @deepseek-ai/dsh runtime")
}

func bundledNodeCommand() ([]string, error) {
	_, argv, err := bundledRuntime()
	return argv, err
}

var (
	ignoredExeMu sync.Mutex
	ignoredExe   string
)

// logIgnoredDSHExe says once per value that a release build ignored DSH_EXE:
// resolveLaunch runs several times per start, and the same line three times is
// noise, but saying it not at all is how the original bug stayed invisible.
func logIgnoredDSHExe(exe string) {
	ignoredExeMu.Lock()
	seen := ignoredExe == exe
	ignoredExe = exe
	ignoredExeMu.Unlock()
	if !seen {
		log.Printf("dsh: 忽略 DSH_EXE（%s）：正式包只用 Qiao 自己的运行时", exe)
	}
}

// runtimePinned reports whether this build carries its own runtime server
// (RuntimeBaseURL comes from the release ldflags). A release build runs only
// the runtime it pinned: cache, then the copy inside the app, then the pinned
// download. DSH_EXE, DSH_REPO and a dsh on PATH are development builds' alone
// (RuntimeBaseURL == "", the one switch) — a leftover variable on a Windows
// machine used to take the whole release build off its own runtime, and with
// it the Office component and bsk. Because of that, a release build's src.Kind
// is only sourceCache or sourceBundled, so the Office and bsk kind gates in
// officeEnv/dshPackageEnv always pass there.
func runtimePinned() bool {
	return strings.TrimSpace(RuntimeBaseURL) != ""
}

func resolveLaunch(c DSHConfig) (resolvedDSH, error) {
	if len(c.Command) > 0 {
		// Tests and internal callers only: nothing in the product sets
		// DSHConfig.Command, so a release build never gets sourceManual this way.
		return resolvedDSH{Argv: c.Command, Kind: sourceManual}, nil
	}
	// A release build runs the runtime it pinned and nothing else: DSH_EXE used
	// to win here, and one leftover variable on a Windows machine took the whole
	// build off its own runtime, silently closing Office and bsk.
	// Same courtesy as DSH_REPO below: a release build ignores DSH_EXE, and it
	// says so — a leftover DSH_EXE on this machine is what took the Windows
	// build off its own runtime (and Office and bsk with it) in the first place.
	if runtimePinned() {
		if exe := strings.TrimSpace(os.Getenv("DSH_EXE")); exe != "" {
			logIgnoredDSHExe(exe)
		}
	}
	if !runtimePinned() {
		if exe := os.Getenv("DSH_EXE"); exe != "" {
			if _, err := os.Stat(exe); err != nil {
				return resolvedDSH{}, err
			}
			return resolvedDSH{
				Argv: append([]string{exe}, webFlags()...),
				Kind: sourceManual,
				Path: exe,
			}, nil
		}
	}
	// Qiao's own runtime (cache, then the copy inside the app) comes before a
	// dsh on PATH: that one is the user's CLI install, whose version Qiao does
	// not pin and must not change.
	if argv, ok := cacheRuntimeCommand(); ok {
		return resolvedDSH{Argv: argv, Kind: sourceCache, Path: runtimeCacheDir()}, nil
	}
	if root, argv, err := bundledRuntime(); err == nil {
		return resolvedDSH{Argv: argv, Kind: sourceBundled, Path: root}, nil
	}
	if !runtimePinned() {
		if r, ok := pathDSH(); ok {
			return r, nil
		}
	}
	return resolvedDSH{}, errNoDSH
}

// pathDSH is a dsh already on PATH: the developer's own CLI install, which
// Qiao does not pin. Development builds may fall back to it; a release build
// never does — its runtime is fixed (user: 只用我们的运行时).
func pathDSH() (resolvedDSH, bool) {
	exe, err := lookNamed("dsh")
	if err != nil || exe == "" || isDSHGoShim(exe) {
		return resolvedDSH{}, false
	}
	if _, err := os.Stat(exe); err != nil {
		return resolvedDSH{}, false
	}
	return resolvedDSH{
		Argv: append([]string{exe}, webFlags()...),
		Kind: sourcePath,
		Path: exe,
	}, true
}

// downloadRuntime fetches the pinned runtime. An offline first start used to
// hang after the response headers; every download now gives up once
// downloadStallTimeout passes without data (runtime.go), so a slow line that
// keeps delivering is no longer cut off by a bound on the whole download (90 s
// until 2026-11-15, which a 292MB runtime missed below about 3 MB/s).
func downloadRuntime(ctx context.Context, onPrep PrepReporter) error {
	err := fetchCachedRuntime(ctx, onPrep, pinnedDSHVersion())
	if err == nil {
		noteInstallSizeChanged()
	}
	return err
}

// noDSHError says what to do about it, with why the download did not work: a
// release build cannot be rescued with DSH_EXE any more, so pointing at it
// would be a dead end. Reinstalling Qiao is never the advice: it leaves the
// runtime directory alone.
func noDSHError(download error) error {
	if runtimePinned() {
		switch {
		case download != nil:
			return errors.New("没有可用的运行时：" + runtimeInstallAdvice(download))
		case runtimeLooksValid(runtimeCacheDir()):
			// Downloaded, but still not something Qiao can launch.
			return errors.New("没有可用的运行时：运行时已经下载，但启动不了，点重试")
		default:
			return errors.New("没有可用的运行时：没有找到 Qiao 的运行时，点重试会重新下载")
		}
	}
	return fmt.Errorf("no dsh available: install dsh, set DSH_EXE / DSH_REPO, or set DSH_RUNTIME_BASE_URL (download: %v)", download)
}

// runtimeInstallAdvice is one sentence on what to do about a failed runtime
// download or install: the network only when the download is what failed,
// security software when a write or rename was refused (Windows, 2026-11-30),
// the disk when it is full. The error itself is not in it (user 2026-12-03:
// the welcome window showed raw dial/HTTP text); it goes to the log here, so
// 复制诊断信息 still carries it.
func runtimeInstallAdvice(err error) string {
	log.Printf("install failed: %s", redactLogLine(logErr(err)))
	var local installLocalError
	switch {
	case errors.Is(err, errDownloadStalled):
		return fmt.Sprintf("下载卡住了（%s 没收到新数据），已下好的部分留着，检查网络后点重试会接着下", stallText())
	case diskFull(err):
		return "磁盘空间不够，腾出空间后点重试"
	case blockedBySecurity(err):
		return blockedAdvice()
	case errors.As(err, &local):
		return "安装没完成，点重试"
	default:
		return "下载失败，检查网络后点重试"
	}
}

// runtimeUpdateFailure is what the update card says when switching the
// runtime failed.
func runtimeUpdateFailure(err error) string {
	if errors.Is(err, errNoDSH) {
		return err.Error()
	}
	return runtimeInstallAdvice(err)
}

func resolveDevFallback() (resolvedDSH, bool) {
	if runtimePinned() {
		// A release build runs the runtime it pinned; the developer paths are
		// not a fallback there (they used to be, and quietly won over it).
		if repo := strings.TrimSpace(os.Getenv("DSH_REPO")); repo != "" {
			log.Printf("dsh: 忽略 DSH_REPO（%s）：正式包只用 Qiao 自己的运行时", repo)
		}
		return resolvedDSH{}, false
	}
	repo := os.Getenv("DSH_REPO")
	if repo == "" {
		home, _ := os.UserHomeDir()
		repo = strings.Replace(defaultRepo, "~/", home+"/", 1)
	}
	bin := filepath.Join(repo, "apps", "cli", "lib", "bin.js")
	if _, err := os.Stat(bin); err == nil {
		node := "node"
		if p, err := lookNamed("node"); err == nil {
			node = p
		}
		return resolvedDSH{
			Argv: append([]string{node, bin}, webFlags()...),
			Kind: sourceRepo,
			Path: repo,
		}, true
	}
	if argv, ok := hotNpxArgv(bundledDSHVersion()); ok {
		return resolvedDSH{Argv: argv, Kind: sourceNpx}, true
	}
	return resolvedDSH{}, false
}

func hotNpxArgv(pin string) ([]string, bool) {
	npx, err := lookNamed("npx")
	if err != nil || npx == "" || pin == "" {
		return nil, false
	}
	if !npxHasCachedPin(pin) {
		return nil, false
	}
	return append([]string{npx, "-y", "@deepseek-ai/dsh@" + pin}, webFlags()...), true
}

func npxHasCachedPin(pin string) bool {
	home, err := os.UserHomeDir()
	if err != nil {
		return false
	}
	root := filepath.Join(home, ".npm", "_npx")
	if _, err := os.Stat(root); err != nil {
		return false
	}
	found := false
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || found {
			return err
		}
		if d.Name() != "package.json" {
			return nil
		}
		if filepath.Base(filepath.Dir(path)) != "dsh" {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		if strings.Contains(string(b), `"version": "`+pin+`"`) {
			found = true
			return fs.SkipAll
		}
		return nil
	})
	return found
}

func (c DSHConfig) resolveCommand() ([]string, error) {
	r, err := c.resolve()
	if err != nil {
		return nil, err
	}
	return r.Argv, nil
}

func (c DSHConfig) resolve() (resolvedDSH, error) {
	r, err := resolveLaunch(c)
	if err == nil {
		return r, nil
	}
	if !errors.Is(err, errNoDSH) {
		return resolvedDSH{}, err
	}
	if r, ok := resolveDevFallback(); ok {
		return r, nil
	}
	return resolvedDSH{}, noDSHError(nil)
}

func (d *DSH) ensureCommand(ctx context.Context) ([]string, error) {
	d.report(prepStartProgress())
	r, err := resolveLaunch(d.config)
	d.steps.mark("resolve")
	if err == nil {
		d.setSource(r)
		d.prepareOffice(ctx, r)
		d.steps.mark("office")
		return r.Argv, nil
	}
	if !errors.Is(err, errNoDSH) {
		return nil, err
	}
	if !runtimePinned() {
		if r, ok := pathDSH(); ok {
			d.setSource(r)
			d.prepareOffice(ctx, r)
			return r.Argv, nil
		}
	}
	download := downloadRuntime(ctx, d.config.OnPrep)
	// Also after a failed download: the install may have put back the working
	// runtime an earlier failed upgrade left aside (restoreAsideTree).
	if r, err := resolveLaunch(d.config); err == nil {
		if download != nil {
			log.Printf("dsh runtime: %v; starting the runtime already in place", download)
		}
		d.setSource(r)
		d.prepareOffice(ctx, r)
		return r.Argv, nil
	}
	if download != nil {
		msg := runtimeInstallAdvice(download)
		if !runtimePinned() && errors.Is(download, errDownloadStalled) {
			msg += "，先找其它可用的 dsh"
		}
		d.report(PrepProgress{Stage: "error", Message: msg})
	}
	if r, ok := resolveDevFallback(); ok {
		d.setSource(r)
		return r.Argv, nil
	}
	return nil, noDSHError(download)
}

// prepareOffice installs the Office component before dsh starts, so this
// launch already has the Office skills (officeEnv); what went wrong is logged
// and written to the status file the extension page reads (recordOfficeAttempt),
// and the next launch tries again. The bsk CLI downloads in the background
// instead (fetchBSKInBackground) when the external browser is on
// (extbrowser.go): the browser-skill row is enabled then and finds the CLI
// once it is there.
func (d *DSH) prepareOffice(ctx context.Context, r resolvedDSH) {
	rememberOfficeLaunch(r)
	// ensureCommand runs twice on a start (Start, then the launch loop): attempt
	// the install once per supervisor and dsh, not twice — a failing install
	// used to download 52MB twice, write the status twice and report the error
	// twice. The cost is that a dsh crash-restart in the same Qiao run does not
	// retry: the extension page's 重试 button is the way to try again, and the
	// next start of Qiao retries by itself.
	key := string(r.Kind) + "|" + r.Path
	d.officeMu.Lock()
	done := d.officeDone == key
	d.officeDone = key
	d.officeMu.Unlock()
	if done {
		fetchBSKInBackground(ctx)
		return
	}
	// The install the client's start began (prefetchComponents) is not
	// waited for: only the runtime holds dsh up. Queued means it waits for
	// this dsh to come up first (prefetchSteps.waitDSH), so its unpack does not
	// slow the cold start. This launch goes without the Office skills; once
	// the install lands, the shell restarts dsh when idle (office_enable.go).
	if componentFetches.running("office") || (officeQueued.Load() && checkOffice(officeDir()) != nil) {
		log.Printf("office component: still installing in the background; dsh starts without it this time")
		fetchBSKInBackground(ctx)
		return
	}
	officeInstallMu.Lock()
	hadOffice := checkOffice(officeDir()) == nil
	attempt := ensureOffice(ctx, d.config.OnPrep, r)
	if attempt == nil && !hadOffice && checkOffice(officeDir()) == nil {
		noteInstallSizeChanged()
	}
	msg := recordOfficeAttempt(r, attempt)
	officeInstallMu.Unlock()
	// Only a real failed attempt is an error for the prep screen (there is no
	// console in a Windows build): the cases ensureOffice skips on purpose —
	// a dev build with no download address, a dsh that is not Qiao's own — go
	// to the status file and the log only, or every dev machine would see an
	// error card on each start. dsh starts either way.
	if attempt != nil && msg != "" {
		d.report(PrepProgress{Stage: "error", Message: msg})
	}
	fetchBSKInBackground(ctx)
}

func (d *DSH) setSource(r resolvedDSH) {
	d.mu.Lock()
	changed := d.source.Kind != r.Kind || d.source.Path != r.Path
	d.source = r
	d.mu.Unlock()
	if changed {
		ver := ""
		if r.Kind == sourceCache || r.Kind == sourceBundled {
			ver = readRuntimeVersion(r.Path)
		}
		log.Printf("dsh runtime: source=%s version=%s path=%s", r.Kind, ver, r.Path)
	}
	// Said at resolve time: dsh started: only shows up once it did start, and
	// knowing which runtime was chosen matters most when it does not.
	if !runtimePinned() {
		switch r.Kind {
		case sourceManual:
			log.Printf("dsh: 开发构建，使用 DSH_EXE 指定的 dsh：%s（Office 与 bsk 不启用）", r.Path)
		case sourcePath:
			log.Printf("dsh: 开发构建，使用 PATH 上的 dsh：%s（Office 与 bsk 不启用）", r.Path)
		}
	}
}

func (d *DSH) Source() resolvedDSH {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.source
}

func (d *DSH) setLastURL(url string) {
	d.mu.Lock()
	d.lastURL = url
	d.mu.Unlock()
}

func (d *DSH) LastURL() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.lastURL
}

func (d *DSH) report(p PrepProgress) {
	// A dsh Qiao stopped itself (sign-out, workspace switch, quit) is not a
	// failure: whatever its loop runs into on the way out never reaches the
	// prep page as an error or the recover card.
	if (p.Stage == "error" || p.Stage == prepRecoverStage) && d.isClosed() {
		log.Printf("dsh: stopped on purpose; not showing %s: %s", p.Stage, redactLogLine(p.Message))
		return
	}
	reportPrep(d.config.OnPrep, p)
}

// killCurrent stops the running dsh process without marking the supervisor closed,
// so the Start loop relaunches.
func (d *DSH) killCurrent() {
	d.mu.Lock()
	cmd := d.cmd
	d.restartAsked = cmd != nil && cmd.Process != nil
	d.mu.Unlock()
	d.signalWake()
	if cmd == nil || cmd.Process == nil {
		return
	}
	killProcessForce(cmd)
}

// NewDSH returns a supervisor. onReady is invoked with the authenticated
// startup URL as soon as dsh announces it.
func NewDSH(cfg DSHConfig, onReady func(url string)) *DSH {
	return &DSH{config: cfg, onReady: onReady}
}

// wakeChan is d.wake, made on first use (tests build a DSH{} by hand).
func (d *DSH) wakeChan() chan struct{} {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.wake == nil {
		d.wake = make(chan struct{}, 1)
	}
	return d.wake
}

// signalWake ends a wait between launches now, or the next one at once.
func (d *DSH) signalWake() {
	select {
	case d.wakeChan() <- struct{}{}:
	default:
	}
}

// Start launches dsh and blocks supervising it until Close is called or the
// retry budget is exhausted.
func (d *DSH) Start(ctx context.Context) error {
	// A supervisor stopped by Close (sign-out) may be started again.
	d.mu.Lock()
	d.closed = false
	d.mu.Unlock()
	d.steps = newLaunchSteps(nil)
	// Background installs wait for this start (office_enable.go).
	dshStartGate.begin()
	defer dshStartGate.done()
	log.Printf("dsh supervisor: starting, %s after the client started", fmtStepDuration(time.Since(clientStarted)))
	if _, err := d.ensureCommand(ctx); err != nil {
		d.report(PrepProgress{Stage: "error", Message: err.Error()})
		return err
	}
	if d.config.AfterResolve != nil {
		d.config.AfterResolve(ctx, d)
		d.steps.mark("update check")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// failures: launches in a row that never came up. crashes: when the
	// launches that did come up exited on their own, within readyCrashWindow.
	var (
		failures int
		crashes  []time.Time
	)
	for attempt := 0; ; attempt++ {
		ready, err := d.launchOnce(ctx)
		if err != nil {
			// A start that could not even be made (spawn failed, no
			// workspace): say so on the prep page, whose 重试 starts the
			// supervisor again. A dead harness page with no word was what the
			// user saw before.
			if ctx.Err() == nil && !d.isClosed() {
				log.Printf("dsh: could not be started: %v", err)
				d.report(PrepProgress{Stage: "error", Message: err.Error()})
			}
			return err
		}
		// Every exit, for lining up with what the user saw (a harness page
		// reloaded out of the blue is a dsh restart: onReady opens it again).
		d.mu.Lock()
		code, tail, asked := d.exitCode, append([]string(nil), d.tail...), d.restartAsked
		exit := dshExit{code: code, how: d.exitHow, after: d.exitAfter, reports: d.exitReports}
		d.restartAsked = false
		d.mu.Unlock()
		// Stopped by Close (sign-out, workspace switch, quit): Close already
		// wrote "dsh stopped"; the exit code and last output of a process we
		// killed say nothing.
		if d.isClosed() {
			return nil
		}
		log.Print(dshExitReport(exit, ready, attempt, false, tail))
		wait := restartDelay
		switch {
		case asked:
			// A restart Qiao asked for (recover, restore): no crash, nothing
			// about the pack; the next launch starts the counts afresh.
			failures, crashes = 0, nil
		case ready:
			d.notePackOutcome(ready, tail)
			failures = 0
			now := time.Now()
			crashes = recentCrashes(append(crashes, now), now)
			if len(crashes) >= maxReadyCrashes {
				log.Printf("dsh exited %d times in %s after it had come up; not restarting it again", len(crashes), readyCrashWindow)
				d.report(recoverPrepProgress(d.home(), ""))
				return errors.New("dsh kept exiting after it came up; giving up after " +
					itoa(len(crashes)) + " exits")
			}
			wait = readyBackoff(len(crashes))
		default:
			d.notePackOutcome(ready, tail)
			failures++
			if failures > maxRestarts {
				if lines := d.lastOutput(); lines != "" {
					log.Printf("dsh exited repeatedly; last output:\n%s", lines)
				}
				d.report(recoverPrepProgress(d.home(), ""))
				return errors.New("dsh exited repeatedly; giving up after " +
					itoa(failures-1) + " restarts")
			}
		}
		log.Printf("dsh exited (ready=%v, attempt=%d); restarting in %s", ready, attempt, fmtStepDuration(wait))
		select {
		case <-ctx.Done():
			log.Printf("dsh: not restarting it: %v", ctx.Err())
			return ctx.Err()
		case <-time.After(wait):
		case <-d.wakeChan():
		}
		if d.isClosed() {
			return nil
		}
	}
}

// recentCrashes keeps the exits within readyCrashWindow of now.
func recentCrashes(at []time.Time, now time.Time) []time.Time {
	out := at[:0]
	for _, t := range at {
		if now.Sub(t) < readyCrashWindow {
			out = append(out, t)
		}
	}
	return out
}

// readyBackoff is the wait before the next start after the n-th exit (1…) of
// a dsh that had come up, within readyCrashWindow.
func readyBackoff(n int) time.Duration {
	d := readyRestartDelay
	for i := 1; i < n && d < readyRestartMaxDelay; i++ {
		d *= 2
	}
	return min(d, readyRestartMaxDelay)
}

// notePackOutcome: a launch with the startup pack that never came up turns
// the pack off for the rest of this run (the next attempt starts as before),
// and when that attempt does come up the pack is marked bad, so later starts
// do not try it again. A launch that fails either way says nothing about it.
//
// A dsh that came up with the pack and later died with the hook in its last
// output (a stack through startup-hook.mjs) turns the pack off for the rest
// of this run only: the hook wraps every resolve and load, so any module
// error (a broken plugin loaded late, a missing file) carries its frames
// too, and that says nothing against the pack — it is neither suspected nor
// marked bad, and the next Qiao start uses it again.
func (d *DSH) notePackOutcome(ready bool, tail []string) {
	if ready && d.packUsed != "" && hookInTail(tail) {
		log.Printf("startup pack: dsh exited with the startup hook in its last output; the rest of this run goes without the pack")
		d.packOff = true
		return
	}
	switch {
	case !ready && d.packUsed != "":
		log.Printf("startup pack: dsh did not come up with it; the next start goes without")
		d.packOff = true
		d.packSuspect = d.packUsed
	case ready && d.packUsed == "" && d.packSuspect != "":
		log.Printf("startup pack: dsh came up without it, not with it; not using that pack again")
		markStartupPackBad(d.packSuspect)
		d.packSuspect = ""
	}
}

// hookInTail: dsh's last output has a stack frame in the startup hook.
func hookInTail(tail []string) bool {
	for _, line := range tail {
		if strings.Contains(line, startupHookFileName) {
			return true
		}
	}
	return false
}

// home is the dsh home for the next launch.
func (d *DSH) home() string {
	if d.config.Home != "" {
		return d.config.Home
	}
	return session.home()
}

func (d *DSH) launchOnce(ctx context.Context) (bool, error) {
	if d.steps == nil {
		d.steps = newLaunchSteps(nil)
	}
	argv, err := d.ensureCommand(ctx)
	if err != nil {
		d.report(PrepProgress{Stage: "error", Message: err.Error()})
		return false, err
	}
	home := d.home()
	if home == "" {
		err := errors.New("no workspace signed in")
		d.report(PrepProgress{Stage: "error", Message: err.Error()})
		return false, err
	}
	// A backup restored from the settings page (dsh-qiao-backup) is swapped in
	// here, while no dsh holds the home open (restore.go).
	if hasStagedRestore(home) {
		d.report(PrepProgress{Stage: "start", Message: stagedRestoreMessage(home)})
		if _, err := applyStagedRestore(home, time.Now()); err != nil {
			log.Printf("restore: %v", err)
		}
		d.steps.mark("restore")
	}
	// A team imported by an older Qiao lost the personal plugins from its
	// profile manifest (team_import_profile.go).
	repairImportedProfiles(home, time.Now())
	// The Bot team's lock from the dsh before this one (botlock.go).
	freeBotLock(home)
	// The multi-root workspace plugin is replaced by dsh-qiao-workspaces (multiroot.go).
	if err := dropMultiRootBundle(home); err != nil {
		log.Printf("dsh: remove the multi-root workspace plugin: %v", logErr(err))
	}
	if err := seedProfileDefaults(home); err != nil {
		log.Printf("dsh: seed profile defaults: %v", err)
	}
	d.steps.mark("profile")
	d.report(prepStartProgress())
	var packEnv []string
	d.packUsed = ""
	if !d.packOff {
		argv, packEnv, d.packUsed = withStartupPack(ctx, argv, d.Source())
		d.steps.mark("startup pack")
	}
	// Crash reports only for Qiao's own runtime (its pinned node takes every flag): a
	// developer's dsh on PATH or the dev fallback's system node may be older than
	// --report-exclude-env (22.13) and would not start at all.
	reports := ""
	if kind := d.Source().Kind; kind == sourceCache || kind == sourceBundled {
		reports = prepareDSHReports()
	}
	argv = withCrashReports(argv, reports)
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = append(launchEnv(home, d.Source()), packEnv...)
	d.officeLoaded.Store(envHasOffice(cmd.Env))
	d.steps.mark("env")
	applyProcAttr(cmd)

	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw
	// Wait also waits for the output copy, which ends only when every holder
	// of dsh's stdout/stderr has let go: a child dsh started (a shell command,
	// an MCP server) that inherited them and outlives a crashed dsh would
	// hold Wait, and the restart, for as long as it runs. The job / process
	// group that ends those children is let go only after Wait returns.
	cmd.WaitDelay = dshWaitDelay

	d.mu.Lock()
	d.cmd = cmd
	d.tail = nil
	d.exitCode = -1
	d.exitHow, d.exitAfter, d.exitReports = "", 0, nil
	d.restartAsked = false
	d.mu.Unlock()
	select {
	case <-d.wakeChan():
	default:
	}

	if err := cmd.Start(); err != nil {
		_ = pw.Close()
		return false, err
	}
	waitErr := make(chan error, 1)
	go func() {
		waitErr <- cmd.Wait()
		_ = pw.Close()
	}()
	started := time.Now()
	stopReap := startDeathReaper(cmd.Process.Pid)
	defer stopReap()
	// The hang watchdog runs from "ready" until this launch's Wait returns.
	watchCtx, stopWatch := context.WithCancel(ctx)
	defer stopWatch()
	d.steps.mark("spawn")
	log.Printf("dsh started (pid %d): %s", cmd.Process.Pid, redactLogLine(strings.Join(argv, " ")))
	log.Printf("dsh start steps: %s", d.steps.line())
	d.steps = nil
	// Trees an install threw away are deleted only now, off the launch's
	// critical path (install_discard.go).
	go sweepInstallDiscards("dsh started")

	ready := false
	var forward dshLogForwarder
	sc := bufio.NewScanner(pr)
	sc.Buffer(make([]byte, dshLineMax), dshLineMax)
	sc.Split(scanDSHLines)
	for sc.Scan() {
		line := sc.Text()
		d.noteOutput(line)
		if out, ok := forward.keep(line); ok {
			log.Printf("dsh: %s", out)
		}
		if ready {
			continue
		}
		if url, ok := parseDSHWebURL(line); ok {
			ready = true
			d.setLastURL(url)
			d.up.Store(true)
			dshStartGate.done()
			log.Printf("dsh ready: %s", redactLogLine(url))
			go watchDSH(watchCtx, url, func() { askDSHReport(cmd) }, func() {
				if !d.isClosed() {
					killHungDSH(cmd)
				}
			})
			// Closed meanwhile (sign-out, workspace switch): this dsh is on its
			// way out; opening its page would replace the prep window.
			if d.onReady != nil && !d.isClosed() {
				d.onReady(url)
			}
		}
	}
	if err := sc.Err(); err != nil {
		// Scan stopped early: keep reading, or dsh blocks on its next write
		// and Wait (above) on the copy.
		log.Printf("dsh: output not followed any further: %v", err)
		_, _ = io.Copy(io.Discard, pr)
	}
	err = <-waitErr
	stopWatch()
	d.up.Store(false)
	d.mu.Lock()
	asked := d.restartAsked
	d.mu.Unlock()
	if err != nil && ctx.Err() == nil && !asked && !d.isClosed() {
		log.Printf("dsh exited with error: %v", err)
	}
	d.mu.Lock()
	if cmd.ProcessState != nil {
		d.exitCode = cmd.ProcessState.ExitCode()
		d.exitHow = exitHow(cmd.ProcessState)
	}
	d.exitAfter = time.Since(started)
	d.exitReports = newDSHReports(reports, started)
	d.mu.Unlock()
	return ready, nil
}

// dshLineMax is the longest dsh output line read as one; a longer one comes
// in pieces of this size (scanDSHLines).
const dshLineMax = 64 * 1024

// scanDSHLines is bufio.ScanLines, except that a line longer than dshLineMax
// comes out in pieces instead of ending the scan with bufio.ErrTooLong: a
// scan that ended there stopped reading dsh's output, dsh blocked on its next
// write, and Wait never returned.
func scanDSHLines(data []byte, atEOF bool) (int, []byte, error) {
	adv, tok, err := bufio.ScanLines(data, atEOF)
	if adv == 0 && tok == nil && err == nil && len(data) >= dshLineMax {
		return len(data), data, nil
	}
	return adv, tok, err
}

// dshWaitDelay bounds how long Wait waits for dsh's output pipe once dsh
// itself has exited (exec.Cmd.WaitDelay).
var dshWaitDelay = 3 * time.Second

// Close marks the supervisor stopped and kills the dsh process group.
// launchOnce already Wait()s; a second Wait here raced and blocked Quit
// for up to several seconds after the window closed.
func (d *DSH) Close() {
	d.mu.Lock()
	d.closed = true
	d.lastURL = ""
	cmd := d.cmd
	d.mu.Unlock()
	d.signalWake()
	if cmd == nil || cmd.Process == nil {
		return
	}
	killProcessForce(cmd)
	log.Printf("dsh stopped")
}

func (d *DSH) isClosed() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.closed
}

// qiaoLogTag starts every line meant for qiao.log: dsh-qiao-log writes the
// warnings and errors of dsh's logger (Qiao's plugins, qiao-im's channels,
// dsh's skill loaders) to stderr as `[qiao-log] <logger> <level>: …`, since
// dsh web mounts no output for that logger; the startup hook writes
// `[qiao-log] qiao-startup-pack: …` itself. Plugins log with ctx.logger.warn
// and add nothing here.
const qiaoLogTag = "[qiao-log] "

// imLogLine matches the one kind of output that is not Qiao's: qiao-im's own
// `console.warn('[dsh-im] …')` / `[dsh-feishu] …` lines (upstream dsh-im
// code, kept unchanged).
var imLogLine = regexp.MustCompile(`\[dsh-(?:im|feishu|dingtalk|weixin|wecom|wecom-app|qq|telegram|slack|discord|email|matrix|imessage|whatsapp)[\]:-]`)

// The same message goes to qiao.log at most once per logRepeat (a channel
// that keeps failing to reconnect, a skill that fails on every listing), at
// most logLimit lines per launch, each cut to logLineMax bytes (a failed IM
// delivery's line quotes the message that could not be sent).
const (
	logRepeat  = 10 * time.Minute
	logLimit   = 1000
	logLineMax = 2048
)

// logLeadingTime strips a logger timestamp so repeats compare equal.
var logLeadingTime = regexp.MustCompile(`^[\d/: .TZ+-]*`)

// dshLogForwarder picks the dsh output lines that also go to qiao.log; the
// rest stay only in the exit report's tail. Not safe for concurrent use: one
// per launch, fed by the output loop.
type dshLogForwarder struct {
	// last is when each distinct message last went to qiao.log; count how
	// many went this launch.
	last  map[string]time.Time
	count int
	now   func() time.Time
}

// keep reports whether line goes to qiao.log, and in what form: redacted (an
// error quoted there can carry a request header or a key, 12-08), cut, and
// limited as above.
func (f *dshLogForwarder) keep(line string) (string, bool) {
	if strings.Contains(line, qiaoLogTag) || imLogLine.MatchString(line) {
		return f.limit(line)
	}
	// Dev plugins (devplugins.go): what dsh's hmr watched and reloaded, so a
	// saved plugin file can be checked in qiao.log instead of by restarting.
	if devPluginsDir() != "" && strings.Contains(strings.ToLower(line), "hmr") {
		return redactLogLine(line), true
	}
	return "", false
}

func (f *dshLogForwarder) limit(line string) (string, bool) {
	now := time.Now
	if f.now != nil {
		now = f.now
	}
	t := now()
	key := logLeadingTime.ReplaceAllString(line, "")
	if last, ok := f.last[key]; (ok && t.Sub(last) < logRepeat) || f.count >= logLimit {
		return "", false
	}
	if f.last == nil {
		f.last = map[string]time.Time{}
	}
	f.last[key] = t
	f.count++
	line = redactLogLine(line)
	if len(line) > logLineMax {
		line = strings.ToValidUTF8(line[:logLineMax], "") + "…"
	}
	return line, true
}

// dshTailLineMax caps one tail entry, so a giant line (up to dshLineMax a
// piece) neither bloats qiao.log's exit report nor carries much past
// redaction.
const dshTailLineMax = 4 * 1024

// dshTailLines is how much of dsh's output (stdout and stderr) an exit
// report carries.
const dshTailLines = 40

func (d *DSH) noteOutput(line string) {
	line = redactLogLine(line)
	if len(line) > dshTailLineMax {
		line = strings.ToValidUTF8(line[:dshTailLineMax], "") + "…"
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.tail = append(d.tail, line)
	if len(d.tail) > dshTailLines {
		d.tail = append([]string(nil), d.tail[len(d.tail)-dshTailLines:]...)
	}
}

// dshExit is how one dsh launch ended: exit code (-1 unknown), how when the
// code does not say (a signal), how long it ran (0 unknown), and the crash
// reports it left in dshReportsDir.
type dshExit struct {
	code    int
	how     string
	after   time.Duration
	reports []string
}

// dshExitReport is the log entry for one dsh exit: exit code (a Windows crash
// code in hex with its name), how it ended, how long it ran, whether it had
// come up, which attempt of the supervisor it was, whether Qiao stopped it
// (sign-out, quit), the crash reports it left, and its last output.
func dshExitReport(exit dshExit, ready bool, attempt int, stopped bool, tail []string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "dsh exit: code=%s", exitCodeText(exit.code))
	if exit.how != "" {
		fmt.Fprintf(&b, " (%s)", exit.how)
	}
	if exit.after > 0 {
		fmt.Fprintf(&b, " after=%s", roundedDuration(exit.after))
	}
	fmt.Fprintf(&b, " ready=%v attempt=%d stopped=%v", ready, attempt, stopped)
	if len(exit.reports) > 0 {
		fmt.Fprintf(&b, "; crash report: %s", strings.Join(exit.reports, ", "))
	}
	if len(tail) == 0 {
		b.WriteString("; no output")
		return b.String()
	}
	fmt.Fprintf(&b, "; last %d output lines:", len(tail))
	for _, line := range tail {
		b.WriteString("\n  | ")
		b.WriteString(line)
	}
	return b.String()
}

// What redactLogLine takes out of a line before it goes to the log file:
// URL query strings and fragments (dsh's launch URL carries its token),
// credentials written as key=value, Authorization / Cookie headers, bearer
// tokens and API keys.
var (
	logURLTail    = regexp.MustCompile(`(?i)(\b[a-z][a-z0-9+.-]*://[^\s?#"'<>]*)[?#][^\s"'<>]*`)
	logKeyValue   = regexp.MustCompile(`(?i)\b([a-z0-9_-]*(?:token|key|secret|password|passwd|ticket)|session|sid|auth|code)=[^\s&"',;]+`)
	logJSONSecret = regexp.MustCompile(`(?i)("[a-z0-9_-]*(?:token|key|secret|password|passwd|ticket)"\s*:\s*)"[^"]*"`)
	logHeader     = regexp.MustCompile(`(?i)\b(authorization|proxy-authorization|cookie|set-cookie)(\s*[:=]\s*).*`)
	logBearer     = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}`)
	logSecretWord = regexp.MustCompile(`\b(sk|kb|pk)-[A-Za-z0-9_-]{12,}`)
)

func redactLogLine(line string) string {
	line = logURLTail.ReplaceAllString(line, "$1?…")
	line = logHeader.ReplaceAllString(line, "$1$2…")
	line = logKeyValue.ReplaceAllString(line, "$1=…")
	line = logJSONSecret.ReplaceAllString(line, `$1"…"`)
	line = logBearer.ReplaceAllString(line, "$1 …")
	line = logSecretWord.ReplaceAllString(line, "$1-…")
	return line
}

func (d *DSH) lastOutput() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return strings.Join(d.tail, "\n")
}

func itoa(n int) string {
	var b [20]byte
	i := len(b)
	for {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
		if n == 0 {
			break
		}
	}
	return string(b[i:])
}

// OfficeLoaded reports whether the running dsh got the Office skills.
func (d *DSH) OfficeLoaded() bool { return d.officeLoaded.Load() }

// Up reports whether a dsh is running and has announced its address.
func (d *DSH) Up() bool { return d.up.Load() }
