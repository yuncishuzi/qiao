package app

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"qiao/internal/rtslim"
)

var runtimeHTTPClient = &http.Client{
	Transport: &http.Transport{
		Proxy: downloadProxy,
		DialContext: (&net.Dialer{
			Timeout:   15 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		IdleConnTimeout:       90 * time.Second,
	},
}

const (
	runtimeDirName = "dsh-runtime"
)

// runtimeSource is one place a runtime zip can come from.
type runtimeSource struct {
	base string
}

// runtimeSources lists where the pinned runtime ver can be fetched, in order:
// DSH_RUNTIME_BASE_URL alone when set (a directory holding the zip itself, for
// dev and tests); otherwise Qiao's versioned directory <RuntimeBaseURL>/v<ver>.
// A build with a pinned runtime (runtimePinned: release and test builds)
// ignores DSH_RUNTIME_BASE_URL: its SHA256SUMS would come from the same
// place as the zip, so anyone who can set the variable could install any
// runtime.
func runtimeSources(ver string) []runtimeSource {
	if u := runtimeBaseOverride(); u != "" {
		return []runtimeSource{{base: strings.TrimRight(u, "/")}}
	}
	var out []runtimeSource
	if base := strings.TrimRight(strings.TrimSpace(RuntimeBaseURL), "/"); base != "" && ver != "" {
		out = append(out, runtimeSource{base: base + "/v" + ver})
	}
	return out
}

// runtimeBaseOverride is DSH_RUNTIME_BASE_URL in a development build, "" in
// a build with a pinned runtime (logged once).
func runtimeBaseOverride() string {
	if runtimeBaseForTests != "" {
		return runtimeBaseForTests
	}
	u := strings.TrimSpace(os.Getenv("DSH_RUNTIME_BASE_URL"))
	if u != "" && runtimePinned() {
		runtimeOverrideIgnored.Do(func() {
			log.Printf("runtime: DSH_RUNTIME_BASE_URL ignored: this build installs only published runtimes")
		})
		return ""
	}
	return u
}

var runtimeOverrideIgnored sync.Once

// runtimeBaseForTests stands in for DSH_RUNTIME_BASE_URL in tests of a build
// with a pinned runtime (useTestRuntimeBase). Nothing outside tests sets it.
var runtimeBaseForTests string

func runtimeCacheDir() string {
	if d := strings.TrimSpace(os.Getenv("DSH_RUNTIME_DIR")); d != "" {
		return d
	}
	return installDirPath(runtimeDirName)
}

func runtimeOSArch() (string, string) {
	osName := runtime.GOOS
	switch osName {
	case "darwin", "windows", "linux":
	default:
		osName = runtime.GOOS
	}
	archName := runtime.GOARCH
	switch archName {
	case "amd64", "arm64":
	default:
		archName = runtime.GOARCH
	}
	return osName, archName
}

// runtimeAssetName is the full runtime archive: .tar.zst since 2026-12-14
// (archive_zst.go). The client pins its runtime version, and releases from
// then on are published in this format.
func runtimeAssetName() string {
	osName, archName := runtimeOSArch()
	return "dsh-runtime-" + osName + "-" + archName + archiveZstSuffix
}

// runtimeSlimAssetName is the slim archive (internal/rtslim, scripts/
// publish-runtime.sh) published beside the full one since 2026-12: a third
// of the files, a quarter less to download. A release without it falls back
// to the full archive.
func runtimeSlimAssetName() string {
	return strings.TrimSuffix(runtimeAssetName(), archiveZstSuffix) + "-slim" + archiveZstSuffix
}

func runtimeLooksValid(root string) bool {
	if unpackingUnfinished(root) {
		return false
	}
	node := filepath.Join(root, bundledNodeName())
	if fi, err := os.Stat(node); err != nil || fi.IsDir() {
		return false
	}
	if _, err := os.Stat(dshBinJS(root)); err != nil {
		return false
	}
	// A slim runtime's links are set at launch (ensureRuntimeLinks); one whose
	// manifest cannot be read could never be.
	if _, _, err := readRuntimeLinks(root); err != nil {
		return false
	}
	return true
}

// readRuntimeVersion prefers the VERSION stamp written at publish time and
// falls back to the installed package, so a runtime is always self-describing
// and never has to match a version baked into the shell.
func readRuntimeVersion(root string) string {
	if b, err := os.ReadFile(filepath.Join(root, "VERSION")); err == nil {
		if v := strings.TrimSpace(string(b)); v != "" {
			return v
		}
	}
	return readPackageVersion(filepath.Join(root, "node_modules", "@deepseek-ai", "dsh", "package.json"))
}

func readPackageVersion(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(b, &pkg); err != nil {
		return ""
	}
	return strings.TrimSpace(pkg.Version)
}

// cacheRuntimeCommand accepts any structurally valid cache regardless of
// version. A cache off the pin is offered a switch separately (see
// offerDSHUpdate), so a shell update never strands an offline launch.
func cacheRuntimeCommand() ([]string, bool) {
	root := runtimeCacheDir()
	if !runtimeLooksValid(root) {
		return nil, false
	}
	if err := ensureRuntimeLinks(root); err != nil {
		log.Printf("runtime %s: %s", root, logErr(err))
		return nil, false
	}
	return runtimeNodeCommand(root), true
}

func runtimeNodeCommand(root string) []string {
	return append([]string{filepath.Join(root, bundledNodeName()), dshBinJS(root)}, webFlags()...)
}

// fetchCachedRuntime installs dsh runtime ver into the cache, trying each
// runtimeSources entry in turn. A channel source is skipped unless it serves
// exactly ver, and any download whose VERSION differs from ver is rejected.
//
// A download already under way for ver (prefetchComponents at start, before
// the sign-in) is joined, not started again.
func fetchCachedRuntime(ctx context.Context, onPrep PrepReporter, ver string) error {
	return componentFetches.do(ctx, "runtime:"+ver, onPrep, func(report PrepReporter) error {
		return fetchCachedRuntimeNow(ctx, report, ver)
	})
}

func fetchCachedRuntimeNow(ctx context.Context, onPrep PrepReporter, ver string) error {
	if ver == "" {
		return errors.New("no pinned dsh runtime version (dsh.version is empty)")
	}
	if zipPath := runtimeZipOverride(); zipPath != "" {
		switch {
		// A build with a pinned runtime (release and test builds: a test
		// build has no UpdateBaseURL, so that cannot be the switch).
		case runtimePinned():
			log.Printf("runtime %s: QIAO_RUNTIME_ZIP ignored: a release build installs only published runtimes", ver)
		case localZipVersion(zipPath) != "" && localZipVersion(zipPath) != ver:
			log.Printf("runtime %s: QIAO_RUNTIME_ZIP ignored: %s is dsh %s", ver, zipPath, localZipVersion(zipPath))
		default:
			base, asset := splitZipLocation(zipPath)
			log.Printf("runtime %s: QIAO_RUNTIME_ZIP=%s, installing that zip", ver, zipPath)
			err := installRuntimeAsset(ctx, onPrep, base, asset, ver)
			if err == nil || ctx.Err() != nil {
				return err
			}
			// Never the reason a runtime cannot be had: on to the real sources.
			log.Printf("runtime %s: QIAO_RUNTIME_ZIP did not install (%s); using the normal sources", ver, logErr(err))
		}
	}
	if useKeptRuntime(ver) {
		return nil
	}
	sources := runtimeSources(ver)
	if len(sources) == 0 {
		return errors.New("this build has no runtime download address (RuntimeBaseURL)")
	}
	var first error
	for i, src := range sources {
		log.Printf("runtime %s: trying %s", ver, logURL(src.base))
		err := fetchCachedRuntimeFrom(ctx, onPrep, src.base, ver)
		if err == nil {
			return nil
		}
		if first == nil {
			first = err
		}
		// The download checked out but would not unpack or move into place on
		// this computer: another source's copy would fail the same way.
		var local installLocalError
		if errors.As(err, &local) {
			break
		}
		if i+1 < len(sources) {
			log.Printf("runtime %s from %s: %s; trying fallback", ver, logURL(src.base), logErr(err))
		} else {
			log.Printf("runtime %s from %s: %s", ver, logURL(src.base), logErr(err))
		}
	}
	return first
}

func throttlePrep(fn PrepReporter, minInterval time.Duration) PrepReporter {
	if fn == nil {
		return nil
	}
	var mu sync.Mutex
	var last time.Time
	return func(p PrepProgress) {
		if p.Total <= 0 {
			fn(p)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		now := time.Now()
		done := p.Total > 0 && p.Bytes >= p.Total
		if !done && !last.IsZero() && now.Sub(last) < minInterval {
			return
		}
		last = now
		fn(p)
	}
}

// keptRuntimeSuffix names the one runtime kept beside the cache after a switch
// (2026-11-15): a computer that runs two clients pinning different runtimes (a
// dev build of main and the installed release, or a client and the one it just
// updated to) used to download the whole runtime again on every switch, since
// each switch deleted the tree the other one needed.
const keptRuntimeSuffix = ".prev"

func keptRuntimeDir() string { return runtimeCacheDir() + keptRuntimeSuffix }

// useKeptRuntime swaps the kept runtime back in when it is ver, the current
// one becoming the kept one; nothing is downloaded. False leaves the cache as
// it was.
func useKeptRuntime(ver string) bool {
	dest, kept := runtimeCacheDir(), keptRuntimeDir()
	defer lockInstall(dest)()
	if !runtimeLooksValid(kept) || readRuntimeVersion(kept) != ver {
		return false
	}
	aside := ""
	if _, err := os.Stat(dest); err == nil {
		aside = dest + ".old-" + time.Now().Format("20060102-150405")
		if err := renameWhenFree(dest, aside); err != nil {
			log.Printf("runtime %s: the kept copy cannot be swapped in, %s is in use; downloading instead: %v", ver, dest, err)
			return false
		}
	}
	if err := renameWhenFree(kept, dest); err != nil {
		if aside != "" {
			_ = renameWhenFree(aside, dest)
		}
		log.Printf("runtime %s: the kept copy cannot be swapped in; downloading instead: %v", ver, err)
		return false
	}
	if aside != "" {
		keepReplaced(aside, kept, runtimeLooksValid(aside), nil)
	}
	log.Printf("runtime %s: switched back to the copy kept from the last switch, nothing downloaded", ver)
	return true
}

// keepReplaced makes the tree just taken out of use the kept one (dropping the
// one kept before), or removes it when it is not worth keeping. Both drops are
// a rename here and a deletion in the background (discardTree). steps, when
// set, times the drop and the keep.
func keepReplaced(old, kept string, worth bool, steps *launchSteps) {
	if worth {
		err := discardTree(kept)
		steps.mark("drop kept")
		if err == nil {
			err := renameWhenFree(old, kept)
			steps.mark("keep")
			if err == nil {
				log.Printf("install: kept the replaced tree as %s", kept)
				return
			}
		}
	}
	if err := discardTree(old); err != nil {
		log.Printf("install: 换下来的旧目录 %s 没删掉，下次安装会再试: %s", old, logErr(err))
	}
	steps.mark("drop old")
}

// runtimeZipOverride is QIAO_RUNTIME_ZIP: a runtime zip (a local path, or an
// http(s)/file URL) installed before any download, for testing a zip before
// it is published (a slim zip on a real Windows machine). Only development
// and test builds (no UpdateBaseURL) read it, only a zip of the pinned
// version is used, and when it does not install the normal sources are
// tried: a variable left on a machine never holds a runtime back. SHA256SUMS
// beside it is used when there is one.
func runtimeZipOverride() string {
	return strings.TrimSpace(os.Getenv("QIAO_RUNTIME_ZIP"))
}

// localZipVersion is the VERSION stamp of a local runtime zip; "" for a URL
// or a zip that cannot be read (installing it then says why).
func localZipVersion(p string) string {
	if strings.Contains(p, "://") {
		return ""
	}
	r, err := zip.OpenReader(p)
	if err != nil {
		return ""
	}
	defer r.Close()
	prefix := zipRootPrefix(r.File)
	for _, f := range r.File {
		if name, ok := unzipEntryName(f.Name, prefix); ok && name == "VERSION" {
			b, err := readZipEntry(f)
			if err != nil {
				return ""
			}
			return strings.TrimSpace(string(b))
		}
	}
	return ""
}

// splitZipLocation splits a zip's path or URL into installZip's base and
// asset.
func splitZipLocation(loc string) (base, asset string) {
	if strings.Contains(loc, "://") {
		i := strings.LastIndex(loc, "/")
		return loc[:i], loc[i+1:]
	}
	if abs, err := filepath.Abs(loc); err == nil {
		loc = abs
	}
	return filepath.Dir(loc), filepath.Base(loc)
}

// fetchCachedRuntimeFrom installs ver from base: the slim zip when base's
// SHA256SUMS lists it, the full zip otherwise or when the slim one fails for
// anything but this computer (a broken or unfitting zip, links that cannot be
// made, a failed download).
//
// The slim zip is skipped when this computer cannot make a directory link
// beside the runtime (exFAT, FAT32, a network share) and once it has failed
// to unpack into a working runtime for ver here (slimRefusedPath): every
// later try then goes straight to the full zip, whose part download (its own
// file, partPath) resumes across tries.
func fetchCachedRuntimeFrom(ctx context.Context, onPrep PrepReporter, base, ver string) error {
	slim := runtimeSlimAssetName()
	if slimWorthTrying(ver) {
		if _, listed, err := fetchChecksum(ctx, base+"/SHA256SUMS", slim); err == nil && listed {
			err := installRuntimeAsset(ctx, onPrep, base, slim, ver)
			if err == nil {
				discardPartial(partPath(runtimeCacheDir(), runtimeAssetName()))
			}
			if err == nil || ctx.Err() != nil {
				return err
			}
			if errors.Is(err, errLinks) || errors.Is(err, errBadTree) {
				refuseSlim(ver)
			}
			var local installLocalError
			if errors.As(err, &local) && !errors.Is(err, errLinks) {
				return err
			}
			log.Printf("runtime %s: the slim zip did not install (%s); trying the full one", ver, logErr(err))
		}
	}
	err := installRuntimeAsset(ctx, onPrep, base, runtimeAssetName(), ver)
	if err == nil {
		discardPartial(partPath(runtimeCacheDir(), slim))
	}
	return err
}

// slimRefusedPath records the runtime version whose slim zip did not make a
// working runtime on this computer.
func slimRefusedPath() string { return runtimeCacheDir() + ".noslim" }

func refuseSlim(ver string) {
	if err := os.WriteFile(slimRefusedPath(), []byte(ver+"\n"), 0o644); err != nil {
		log.Printf("runtime %s: %s", ver, logErr(err))
	}
}

// slimWorthTrying: the slim zip was not refused for ver here, and a directory
// link can be made beside the runtime.
func slimWorthTrying(ver string) bool {
	if b, err := os.ReadFile(slimRefusedPath()); err == nil && strings.TrimSpace(string(b)) == ver {
		log.Printf("runtime %s: the slim zip did not work here before; using the full one", ver)
		return false
	}
	if err := probeDirLinks(filepath.Dir(runtimeCacheDir())); err != nil {
		log.Printf("runtime %s: no directory links in %s (%s); using the full zip", ver, filepath.Dir(runtimeCacheDir()), logErr(err))
		return false
	}
	return true
}

// probeDirLinksHook is probeDirLinks; tests make it fail.
var probeDirLinksHook = probeDirLinksOnDisk

func probeDirLinks(dir string) error { return probeDirLinksHook(dir) }

// linkProbePrefix names probeDirLinksOnDisk's scratch directories; uninstall
// takes any left behind (isOwnInstallEntry).
const linkProbePrefix = ".qiao-linkprobe-"

// probeDirLinksOnDisk makes and removes a directory link in dir, after
// clearing what an earlier probe left (a crash between the two).
func probeDirLinksOnDisk(dir string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if stale, _ := filepath.Glob(filepath.Join(dir, linkProbePrefix+"*")); len(stale) > 0 {
		for _, p := range stale {
			if err := removeAllNoFollow(p); err != nil {
				log.Printf("runtime: old link probe %s: %s", p, logErr(err))
			}
		}
	}
	probe, err := os.MkdirTemp(dir, linkProbePrefix)
	if err != nil {
		return err
	}
	defer func() { _ = removeAllNoFollow(probe) }()
	target := filepath.Join(probe, "target")
	if err := os.Mkdir(target, 0o755); err != nil {
		return err
	}
	link := filepath.Join(probe, "link")
	if err := makeDirLink(link, target); err != nil {
		return err
	}
	if !dirLinkPointsTo(link, target) {
		return errors.New("the link made does not read back")
	}
	return nil
}

// partPath is where installZip downloads asset for dest: the slim runtime
// zip has its own, so a slim try and a full try never delete each other's
// partial download.
func partPath(dest, asset string) string {
	if strings.HasSuffix(asset, "-slim.zip") || strings.HasSuffix(asset, "-slim"+archiveZstSuffix) {
		return dest + ".slim.part"
	}
	return dest + ".part"
}

func installRuntimeAsset(ctx context.Context, onPrep PrepReporter, base, asset, ver string) error {
	dest := runtimeCacheDir()
	return installZipKeeping(ctx, onPrep, base, asset, dest, keptRuntimeDir(), prepLabels{currentUI().DownloadingAgent, currentUI().InstallingAgent}, runtimeLooksValid, func(dir string) error {
		if !runtimeLooksValid(dir) {
			return errors.New("downloaded runtime is missing node or @deepseek-ai/dsh")
		}
		if got := readRuntimeVersion(dir); got != ver {
			return fmt.Errorf("downloaded runtime is dsh %s, not the pinned %s", got, ver)
		}
		return nil
	}, func(zipPath string) {
		// The startup pack, from the zip's bytes while it is still here
		// (startuppack.go): the first dsh start on this runtime uses it. A
		// .tar.zst cannot be read out of order; the launch builds the pack
		// from the unpacked tree instead (buildStartupPackFn).
		if !isZstArchive(zipPath) {
			buildStartupPackFromZip(zipPath, dest)
		}
	})
}

// prepLabels is what the prep screen shows beside the percentage while
// installZip downloads (Download, "正在下载 Agent 组件…") and while it unpacks
// and swaps the tree in (Install, "正在安装 Agent 组件…").
type prepLabels struct {
	Download string
	Install  string
}

// installZip downloads <base>/<asset>, checks it against <base>/SHA256SUMS
// when that lists it, and puts it at dest once validate accepts the unpacked
// tree (placeTree). usable says whether a tree already at dest is a working
// install worth keeping until the new one is in. The download stage reports
// progress with labels.Download, the unpack stage with labels.Install.
func installZip(ctx context.Context, onPrep PrepReporter, base, asset, dest string, labels prepLabels, usable func(dir string) bool, validate func(dir string) error) error {
	return installZipKeeping(ctx, onPrep, base, asset, dest, "", labels, usable, validate, nil)
}

// installLocks keeps two installs into one dest apart (a double-clicked 重试,
// the launch install and an update): both write dest.part and dest's tree and
// would delete each other's files.
var installLocks sync.Map

func lockInstall(dest string) func() {
	v, _ := installLocks.LoadOrStore(filepath.Clean(dest), &sync.Mutex{})
	mu := v.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// installLocalError is a failure after the download checked out: unpacking or
// moving files on this computer. Another download source cannot help with it.
type installLocalError struct{ err error }

func (e installLocalError) Error() string { return e.err.Error() }
func (e installLocalError) Unwrap() error { return e.err }

// errZipBroken marks a downloaded zip that cannot be read; it is thrown away.
var errZipBroken = errors.New("压缩包坏了")

// errBadTree marks an unpacked tree validate refused.
var errBadTree = errors.New("解压出来的东西不对")

// installZipKeeping is installZip that, when keep is set, moves a replaced
// runtime tree there instead of deleting it (see useKeptRuntime). placed, when
// set, runs once the tree is in, with the zip it came from still there.
func installZipKeeping(ctx context.Context, onPrep PrepReporter, base, asset, dest, keep string, labels prepLabels, usable func(dir string) bool, validate func(dir string) error, placed func(zipPath string)) error {
	defer lockInstall(dest)()
	restoreAsideTree(dest, usable)
	zipURL := base + "/" + asset
	onPrep = throttlePrep(onPrep, 150*time.Millisecond)

	reportPrep(onPrep, PrepProgress{Stage: "download", Message: labels.Download})
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	part := partPath(dest, asset)
	if size, ok := verifiedZip(ctx, part, zipURL, base+"/SHA256SUMS", asset); ok {
		log.Printf("install %s: 上次下好并校验过的压缩包还在（%d 字节），直接用，不再下载", asset, size)
		reportPrep(onPrep, PrepProgress{Stage: "download", Message: labels.Download, Bytes: size, Total: size})
	} else if err := downloadZip(ctx, onPrep, labels.Download, part, zipURL, base+"/SHA256SUMS", asset); err != nil {
		return err
	}

	reportPrep(onPrep, PrepProgress{Stage: "unpack", Message: labels.Install})
	began := time.Now()
	err := placeTree(part, dest, keep, usable, validate, func(n, tot int64) {
		reportPrep(onPrep, PrepProgress{Stage: "unpack", Message: labels.Install, Bytes: n, Total: tot})
	})
	if err != nil {
		log.Printf("install %s → %s failed after %s: %s", asset, dest, time.Since(began).Round(time.Millisecond), logErr(err))
	} else {
		log.Printf("install %s → %s done in %s (%d files)", asset, dest, time.Since(began).Round(time.Millisecond), countFiles(dest))
		if placed != nil {
			placed(part)
		}
	}
	// The verified zip stays for the next try unless it is in or cannot be
	// read: a tree that fails to unpack, move or check on this computer
	// (security software quarantining node.exe, a full disk) is no reason to
	// download 292MB again.
	if err == nil || errors.Is(err, errZipBroken) {
		discardPartial(part)
	}
	if err != nil && !errors.Is(err, errZipBroken) && !errors.Is(err, errBadTree) && !errors.Is(err, errLinks) {
		return installLocalError{err}
	}
	return err
}

// downloadZip downloads zipURL to part and checks it against sumsURL. A
// download that breaks off is kept, so the next try asks for the rest (Range)
// instead of starting the whole runtime (292MB for dsh 0.2.2) again; one that
// checks out is recorded as verified (verifiedZip).
func downloadZip(ctx context.Context, onPrep PrepReporter, message, part, zipURL, sumsURL, asset string) error {
	offset := partialOffset(part, zipURL)
	began := time.Now()
	body, total, start, err := openRemoteAt(ctx, zipURL, offset)
	if err != nil {
		log.Printf("download %s from %s failed to open: %s", asset, logURL(zipURL), logErr(err))
		return fmt.Errorf("download %s: %w", asset, err)
	}
	defer body.Close()
	if start > 0 && partialTotal(part) != total {
		// Same address, different file (a republished release): start over.
		body.Close()
		start = 0
		body, total, _, err = openRemoteAt(ctx, zipURL, 0)
		if err != nil {
			return fmt.Errorf("download %s: %w", asset, err)
		}
		defer body.Close()
	}
	if total < 0 {
		total = 0
	}
	log.Printf("download %s from %s: start at %d, total %d bytes", asset, logURL(zipURL), start, total)
	reportPrep(onPrep, PrepProgress{
		Stage:   "download",
		Message: message,
		Bytes:   start,
		Total:   total,
	})

	file, err := os.OpenFile(part, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return err
	}
	hash := sha256.New()
	if start > 0 {
		// The checksum covers the whole file, so hash what is already there.
		if _, err := io.CopyN(hash, file, start); err != nil {
			file.Close()
			discardPartial(part)
			return fmt.Errorf("读不了上次下到一半的 %s，已删掉，重试会从头下: %w", part, err)
		}
	} else if err := file.Truncate(0); err != nil {
		file.Close()
		return err
	}
	if err := writePartialMeta(part, partialMeta{URL: zipURL, Total: total}); err != nil {
		file.Close()
		return err
	}
	got := start
	pr := &progressReader{r: io.TeeReader(body, hash), n: start, total: total, fn: func(n, tot int64) {
		got = n
		reportPrep(onPrep, PrepProgress{
			Stage:   "download",
			Message: message,
			Bytes:   n,
			Total:   tot,
		})
	}}
	if _, err := io.Copy(file, pr); err != nil {
		file.Close()
		log.Printf("download %s broke off at %d/%d bytes (%s): %s", asset, got, total, speedText(got-start, time.Since(began)), logErr(err))
		return fmt.Errorf("下载 %s 中断（下到 %d/%d 字节，已下的部分留着，重试会接着下）: %w", asset, got, total, err)
	}
	// A connection that ends early without an error leaves io.Copy happy: the
	// file is short and nothing else would notice until the unzip fails. Only
	// compare when the server stated a length (a gzipped answer has none).
	if total > 0 && got != total {
		file.Close()
		log.Printf("download %s short: connection ended at %d/%d bytes", asset, got, total)
		return fmt.Errorf("下载 %s 不完整（收到 %d/%d 字节，连接提前结束了；已下的部分留着，重试会接着下）", asset, got, total)
	}
	if err := file.Close(); err != nil {
		return err
	}
	sum := hex.EncodeToString(hash.Sum(nil))
	log.Printf("download %s done: %s", asset, speedText(got-start, time.Since(began)))
	want, ok, err := fetchChecksum(ctx, sumsURL, asset)
	switch {
	case err != nil:
		log.Printf("download %s: SHA256SUMS unreadable: %s", asset, logErr(err))
		discardPartial(part)
		return err
	case !ok:
		log.Printf("download %s: checksum skipped (SHA256SUMS unreachable or does not list it)", asset)
	case !strings.EqualFold(want, sum):
		log.Printf("download %s: checksum mismatch (got %s, want %s)", asset, sum, want)
		discardPartial(part)
		return fmt.Errorf("checksum mismatch for %s", asset)
	default:
		log.Printf("download %s: checksum ok", asset)
	}
	if err := writePartialMeta(part, partialMeta{URL: zipURL, Total: got, SHA256: sum}); err != nil {
		discardPartial(part)
		return err
	}
	return nil
}

// verifiedZip reports whether part is a whole download of zipURL that passed
// its checksum on an earlier try (and still matches it and SHA256SUMS, when
// that can be read), returning its size. Anything else there is left for
// downloadZip to resume or remove.
func verifiedZip(ctx context.Context, part, zipURL, sumsURL, asset string) (int64, bool) {
	m, ok := readPartialMeta(part)
	if !ok || m.SHA256 == "" {
		return 0, false
	}
	fi, err := os.Stat(part)
	if m.URL != zipURL || err != nil || fi.Size() != m.Total {
		discardPartial(part)
		return 0, false
	}
	if want, listed, err := fetchChecksum(ctx, sumsURL, asset); err == nil && listed && !strings.EqualFold(want, m.SHA256) {
		// Republished since: the kept one is stale.
		discardPartial(part)
		return 0, false
	}
	if sum, err := hashFile(part); err != nil || !strings.EqualFold(sum, m.SHA256) {
		discardPartial(part)
		return 0, false
	}
	return fi.Size(), true
}

func hashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// upgradeInPlace makes an upgrade on Windows unpack straight into dest, the
// old tree moved aside first, instead of renaming a freshly unpacked tree into
// place: security software there refuses to move a directory of new
// executables (2026-11-30), while the old tree's files were scanned long ago.
// Elsewhere an upgrade unpacks next to dest and swaps, so the running tree
// stays whole until the new one is complete. Tests switch it.
var upgradeInPlace = runtime.GOOS == "windows"

// unpackingMarker sits in a tree while unpackInPlace is filling it;
// runtimeLooksValid, checkOffice and checkBSK refuse a tree that still has it.
const unpackingMarker = ".qiao-unpacking"

func unpackingUnfinished(dir string) bool {
	_, err := os.Lstat(filepath.Join(dir, unpackingMarker))
	return err == nil
}

// placeTree unpacks zipPath into dest. Nothing there, or a tree that is not a
// working install (usable false: unfinished, node quarantined, half deleted):
// it is cleared and the zip unpacked in place, since nothing could run from it
// anyway. A working install is replaced by swapping (swapTree), or on Windows
// (upgradeInPlace) moved aside and the zip unpacked in place, the old tree
// put back when that fails. A replaced tree goes to keep (keepReplaced).
func placeTree(zipPath, dest, keep string, usable func(string) bool, validate func(string) error, onProg func(n, total int64)) error {
	// Every step's time goes into one line (2026-12-01): an upgrade on a
	// Windows machine took 1m42s where a fresh install took 5 s, with
	// nothing in the log to say which step.
	steps := newLaunchSteps(nil)
	defer func() { log.Printf("install %s steps: %s", filepath.Base(dest), steps.line()) }()
	cleanOldTrees(dest, usable)
	steps.mark("clean")
	_, statErr := os.Lstat(dest)
	// Also when dest cannot even be looked at: taking it for absent made the
	// unpack fail with a bare "access denied".
	exists := !os.IsNotExist(statErr)
	working := exists && usable(dest)
	steps.mark("check")
	if exists && !working {
		if err := discardTree(dest); err != nil {
			log.Printf("install: 用不了的 %s 删不干净，先挪开再装: %s", dest, logErr(err))
		} else {
			log.Printf("install: cleared the unusable tree at %s", dest)
			exists = false
		}
		steps.mark("clear")
	}
	switch {
	case working && !upgradeInPlace:
		log.Printf("install %s: upgrade, unpack beside and swap", dest)
		return swapTree(zipPath, dest, keep, usable, validate, onProg, steps)
	case working:
		log.Printf("install %s: upgrade in place (old tree moved aside)", dest)
	case exists:
		log.Printf("install %s: tree there is not usable and could not be cleared, moved aside, unpack in place", dest)
	default:
		log.Printf("install %s: install in place", dest)
	}
	old := ""
	if exists {
		// Old files, scanned long ago: renaming them is what security
		// software lets through, unlike a tree of fresh executables.
		old = dest + ".old-" + time.Now().Format("20060102-150405")
		err := renameWhenFree(dest, old)
		steps.mark("move aside")
		if err != nil {
			return fmt.Errorf("上一份 %s 挪不开：里面的文件还被占着（上一个 Qiao 的进程没退出，或安全软件正在扫描）: %w", dest, err)
		}
	}
	if err := unpackInPlace(zipPath, dest, onProg, validate, steps); err != nil {
		if old != "" && working {
			putBackTree(old, dest)
			steps.mark("put back")
		}
		return err
	}
	if old != "" {
		keepReplaced(old, keep, keep != "" && working, steps)
	}
	return nil
}

// putBackTree moves the working tree an upgrade took aside back to dest after
// the upgrade failed. When it cannot, the tree stays at its .old-* name:
// cleanOldTrees spares it and the next install restores it first
// (restoreAsideTree), so the last working install is never deleted.
func putBackTree(old, dest string) {
	if err := discardTree(dest); err != nil {
		log.Printf("install: 没装完的 %s 删不掉，原来那份留在 %s，下次安装会先放回去: %s", dest, old, logErr(err))
		return
	}
	if err := renameWhenFree(old, dest); err != nil {
		log.Printf("install: 原来那份 %s 放不回 %s，留着，下次安装会先放回去: %s", old, dest, logErr(err))
		return
	}
	log.Printf("install: put the working tree back at %s", dest)
}

// runtimeRemoveAll and discardRename are removeAllNoFollow (os.RemoveAll that
// never goes through a slim runtime's junctions) and os.Rename; tests make
// them fail.
var (
	runtimeRemoveAll = removeAllNoFollow
	discardRename    = os.Rename
)

// discardName is where discardTree moves dir: a name no .old-* glob matches
// (a half-deleted old tree there must never be restored), cleaned up with
// dest's leftovers by discardGlob.
func discardName(dir string) string {
	return filepath.Join(filepath.Dir(dir), ".qiao-discard-"+filepath.Base(dir)+"-"+time.Now().Format("20060102-150405.000000000"))
}

func discardGlob(dest string) string {
	return filepath.Join(filepath.Dir(dest), ".qiao-discard-"+filepath.Base(dest)+"*")
}

// discardTree removes a tree that is being thrown away without ever leaving a
// partial tree that passes for an install: on Windows RemoveAll goes on after
// a held file and deletes the marker (it sorts first) while node.exe stays, so
// a half-deleted tree looked like a runtime and was launched, and the next
// install then dropped the last working tree (review, 2026-11-30). The tree
// is renamed to a discard name first when it can be, and then deleted in the
// background (removeLater): dir is free at once, and a 43k-file tree no
// longer holds up the install (2026-12-01). When it cannot be renamed it is
// deleted here; when that fails, whatever is left is marked unfinished.
func discardTree(dir string) error {
	if _, err := os.Lstat(dir); os.IsNotExist(err) {
		return nil
	}
	discard := discardName(dir)
	if err := discardRename(dir, discard); err == nil {
		removeLater(discard)
		return nil
	}
	err := runtimeRemoveAll(dir)
	if err == nil {
		return nil
	}
	if merr := os.WriteFile(filepath.Join(dir, unpackingMarker), nil, 0o644); merr != nil {
		log.Printf("install: %s 删了一半，标记也写不回: %s", dir, logErr(merr))
	}
	return err
}

// restoreAsideTree puts back a working tree an earlier failed upgrade left at
// dest.old-* (putBackTree could not), when dest itself is not a working
// install: the newest one first.
func restoreAsideTree(dest string, usable func(string) bool) {
	if usable(dest) {
		return
	}
	olds, err := filepath.Glob(dest + ".old-*")
	if err != nil || len(olds) == 0 {
		return
	}
	sort.Sort(sort.Reverse(sort.StringSlice(olds)))
	for _, old := range olds {
		if !usable(old) {
			continue
		}
		if err := discardTree(dest); err != nil {
			log.Printf("install: %s 删不掉，%s 先放不回去: %s", dest, old, logErr(err))
			return
		}
		if err := renameWhenFree(old, dest); err != nil {
			log.Printf("install: %s 放不回 %s: %v", old, dest, err)
			return
		}
		log.Printf("install: 把上次换下来还能用的 %s 放回了 %s", old, dest)
		return
	}
}

// cleanOldTrees removes leftovers of earlier swaps whose old tree was locked
// (Windows): a 52MB tree each time, in a directory the user never looks at.
// A working one is spared while dest is not working (restoreAsideTree).
func cleanOldTrees(dest string, usable func(string) bool) {
	// Discards left by an earlier run go in the background, like new ones.
	sweepDiscards(dest)
	olds, err := filepath.Glob(dest + ".old-*")
	if err != nil || len(olds) == 0 {
		return
	}
	spare := !usable(dest) || unpackingUnfinished(dest)
	for _, old := range olds {
		if spare && usable(old) {
			log.Printf("install: %s 还能用，%s 又不能用，先留着", old, dest)
			continue
		}
		if err := discardTree(old); err != nil {
			log.Printf("install: 上次换下来的 %s 删不掉，留着不影响使用，下次再试: %s", old, logErr(err))
		}
	}
}

// swapTree unpacks next to dest and swaps the new tree in once validate
// accepts it, so the working tree stays whole until then.
func swapTree(zipPath, dest, keep string, usable func(string) bool, validate func(string) error, onProg func(n, total int64), steps *launchSteps) error {
	tmpDir := dest + ".tmp"
	if err := removeAllNoFollow(tmpDir); err != nil {
		return fmt.Errorf("旧的临时目录删不掉（可能被别的进程占着）: %w", err)
	}
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		return err
	}
	steps.mark("clear tmp")
	err := unpackArchive(zipPath, tmpDir, onProg)
	steps.mark("unzip")
	if err != nil {
		return fmt.Errorf("解压到 %s 时失败（已解开 %d 个文件）: %w", tmpDir, countFiles(tmpDir), err)
	}
	err = validate(tmpDir)
	steps.mark("validate")
	if err != nil {
		return fmt.Errorf("%w（%d 个文件）: %w", errBadTree, countFiles(tmpDir), err)
	}
	// Take the old tree aside before dropping it: on Windows a file still open
	// there (a python.exe a previous launch left running, an antivirus scan)
	// makes RemoveAll fail part way, and the rename then fails with "access
	// denied" for a reason nobody could see. Renaming the directory away frees
	// the name, and says locked-file when even that does not work.
	old := dest + ".old-" + time.Now().Format("20060102-150405")
	err = renameWhenFree(dest, old)
	steps.mark("move aside")
	if err != nil {
		_ = removeAllNoFollow(tmpDir)
		return fmt.Errorf("上一份 %s 换不掉：里面的文件还被占着（上一个 Qiao 的进程没退出，或安全软件正在扫描）: %w", dest, err)
	}
	err = renameWhenFree(tmpDir, dest)
	steps.mark("swap in")
	if err != nil {
		_ = renameWhenFree(old, dest)
		_ = removeAllNoFollow(tmpDir)
		return fmt.Errorf("把解压好的目录换成 %s 时失败: %w", dest, err)
	}
	keepReplaced(old, keep, keep != "" && usable(old), steps)
	return nil
}

// unpackInPlace unpacks zipPath straight into dest, which must not exist, so
// no directory of fresh executables is renamed: security software on some
// Windows machines refuses that at every retry ("Access is denied" on
// dsh-runtime.tmp → dsh-runtime, 2026-11-30). A marker sits in the tree until
// it is complete and validated, so a failed unpack leaves a tree no check
// takes for an install, which the next try clears.
func unpackInPlace(zipPath, dest string, onProg func(n, total int64), validate func(dir string) error, steps *launchSteps) error {
	marker := filepath.Join(dest, unpackingMarker)
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(marker, nil, 0o644); err != nil {
		_ = os.Remove(dest)
		return err
	}
	steps.mark("mkdir")
	err := unpackArchive(zipPath, dest, onProg)
	steps.mark("unzip")
	if err != nil {
		return fmt.Errorf("解压到 %s 时失败（已解开 %d 个文件）: %w", dest, countFiles(dest), err)
	}
	if err := os.Remove(marker); err != nil {
		log.Printf("install: marker %s cannot be removed: %s", marker, logErr(err))
		return fmt.Errorf("解压好了，但 %s 删不掉: %w", marker, err)
	}
	err = validate(dest)
	steps.mark("validate")
	if err != nil {
		_ = os.WriteFile(marker, nil, 0o644)
		return fmt.Errorf("%w（%d 个文件）: %w", errBadTree, countFiles(dest), err)
	}
	return nil
}

// countFiles counts what landed under dir, for the log line of a failed
// unpack; it stops early on a tree too big to be worth counting.
func countFiles(dir string) int {
	n := 0
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() {
			n++
		}
		if n >= 100000 {
			return fs.SkipAll
		}
		return nil
	})
	return n
}

type progressReader struct {
	r     io.Reader
	n     int64
	total int64
	fn    func(n, total int64)
}

func (p *progressReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	p.n += int64(n)
	if p.fn != nil {
		p.fn(p.n, p.total)
	}
	return n, err
}

// downloadStallTimeout is how long a download may go without receiving a byte
// before it is given up (2026-11-15). There is no bound on the whole download:
// a slow line that keeps delivering finishes, where the old 90 s limit cut the
// 292MB runtime off at about 3 MB/s and the user could never get it.
var downloadStallTimeout = 60 * time.Second

// errDownloadStalled marks a download given up by downloadStallTimeout.
var errDownloadStalled = errors.New("下载卡住了")

// stallText is downloadStallTimeout for messages ("60 秒").
func stallText() string {
	if downloadStallTimeout >= time.Second {
		return fmt.Sprintf("%d 秒", int(downloadStallTimeout/time.Second))
	}
	return downloadStallTimeout.String()
}

func openRemote(ctx context.Context, raw string) (io.ReadCloser, int64, error) {
	body, total, _, err := openRemoteAt(ctx, raw, 0)
	return body, total, err
}

// openRemoteAt opens raw from byte offset when the server allows it. It returns
// the whole file's length (-1 when unknown) and the offset the body actually
// starts at: 0 when the server ignored the Range and sent everything. The body
// fails with errDownloadStalled once downloadStallTimeout passes without data.
func openRemoteAt(ctx context.Context, raw string, offset int64) (io.ReadCloser, int64, int64, error) {
	u, err := url.Parse(raw)
	if filepath.IsAbs(raw) {
		// A plain path (QIAO_RUNTIME_ZIP): C:\x parses as scheme "c".
		u, err = &url.URL{Path: filepath.ToSlash(raw)}, nil
	}
	if err != nil {
		return nil, 0, 0, err
	}
	if u.Scheme == "file" || u.Scheme == "" {
		path := fileURLPath(u)
		f, err := os.Open(path)
		if err != nil {
			return nil, 0, 0, err
		}
		fi, err := f.Stat()
		if err != nil {
			f.Close()
			return nil, 0, 0, err
		}
		if offset <= 0 || offset >= fi.Size() {
			offset = 0
		} else if _, err := f.Seek(offset, io.SeekStart); err != nil {
			f.Close()
			return nil, 0, 0, err
		}
		return f, fi.Size(), offset, nil
	}
	reqCtx, cancel := context.WithCancel(ctx)
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, raw, nil)
	if err != nil {
		cancel()
		return nil, 0, 0, err
	}
	applyDownloadUA(req)
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	resp, err := runtimeHTTPClient.Do(req)
	if err != nil {
		cancel()
		return nil, 0, 0, err
	}
	switch {
	case resp.StatusCode == http.StatusOK:
		return watchStall(resp.Body, cancel), resp.ContentLength, 0, nil
	case resp.StatusCode == http.StatusPartialContent && offset > 0:
		if from, total, ok := parseContentRange(resp.Header.Get("Content-Range")); ok && from == offset {
			return watchStall(resp.Body, cancel), total, offset, nil
		}
	case resp.StatusCode == http.StatusRequestedRangeNotSatisfiable && offset > 0:
	default:
		resp.Body.Close()
		cancel()
		return nil, 0, 0, fmt.Errorf("%s", resp.Status)
	}
	// A range answer that cannot be used (416, or not the bytes asked for):
	// ask for the whole file.
	resp.Body.Close()
	cancel()
	return openRemoteAt(ctx, raw, 0)
}

// parseContentRange reads "bytes <from>-<to>/<total>"; total is -1 for "*".
func parseContentRange(v string) (from, total int64, ok bool) {
	rest, found := strings.CutPrefix(strings.TrimSpace(v), "bytes ")
	if !found {
		return 0, 0, false
	}
	span, size, found := strings.Cut(rest, "/")
	if !found {
		return 0, 0, false
	}
	start, _, found := strings.Cut(span, "-")
	if !found {
		return 0, 0, false
	}
	from, err := strconv.ParseInt(start, 10, 64)
	if err != nil {
		return 0, 0, false
	}
	if size == "*" {
		return from, -1, true
	}
	total, err = strconv.ParseInt(size, 10, 64)
	if err != nil {
		return 0, 0, false
	}
	return from, total, true
}

// stallBody cancels its request once downloadStallTimeout passes without a
// byte, and then says so instead of "context canceled".
type stallBody struct {
	io.ReadCloser
	cancel  context.CancelFunc
	timer   *time.Timer
	stalled atomic.Bool
}

func watchStall(body io.ReadCloser, cancel context.CancelFunc) io.ReadCloser {
	s := &stallBody{ReadCloser: body, cancel: cancel}
	s.timer = time.AfterFunc(downloadStallTimeout, func() {
		s.stalled.Store(true)
		cancel()
	})
	return s
}

func (s *stallBody) Read(b []byte) (int, error) {
	n, err := s.ReadCloser.Read(b)
	if n > 0 && !s.stalled.Load() {
		s.timer.Reset(downloadStallTimeout)
	}
	if err != nil && err != io.EOF && s.stalled.Load() {
		err = fmt.Errorf("%w（%s 没收到新数据）", errDownloadStalled, stallText())
	}
	return n, err
}

func (s *stallBody) Close() error {
	s.timer.Stop()
	err := s.ReadCloser.Close()
	s.cancel()
	return err
}

// partialMeta sits beside a .part download and names what it is part of, so a
// resume never appends to bytes of another file.
// Once the whole file is there and passed its checksum, SHA256 records the
// sum it was verified as (verifiedZip) and Total its size.
type partialMeta struct {
	URL    string `json:"url"`
	Total  int64  `json:"total"`
	SHA256 string `json:"sha256,omitempty"`
}

func readPartialMeta(part string) (partialMeta, bool) {
	var m partialMeta
	b, err := os.ReadFile(part + ".json")
	if err != nil || json.Unmarshal(b, &m) != nil {
		return m, false
	}
	return m, true
}

func writePartialMeta(part string, m partialMeta) error {
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return os.WriteFile(part+".json", b, 0o644)
}

// partialOffset is how many bytes of url an earlier try left in part; 0 (and
// the leftovers removed) when there is nothing usable.
func partialOffset(part, url string) int64 {
	m, ok := readPartialMeta(part)
	fi, err := os.Stat(part)
	if !ok || err != nil || m.URL != url || m.Total <= 0 || fi.Size() <= 0 || fi.Size() >= m.Total {
		discardPartial(part)
		return 0
	}
	return fi.Size()
}

// partialTotal is the file length recorded for part (0 when unknown).
func partialTotal(part string) int64 {
	m, _ := readPartialMeta(part)
	return m.Total
}

func discardPartial(part string) {
	_ = os.Remove(part)
	_ = os.Remove(part + ".json")
}

func fileURLPath(u *url.URL) string {
	if u.Host != "" && runtime.GOOS == "windows" {
		return filepath.FromSlash(u.Host + "/" + strings.TrimPrefix(u.Path, "/"))
	}
	return filepath.FromSlash(u.Path)
}

func fetchChecksum(ctx context.Context, sumsURL, asset string) (string, bool, error) {
	body, _, err := openRemote(ctx, sumsURL)
	if err != nil {
		return "", false, nil
	}
	defer body.Close()
	b, err := io.ReadAll(body)
	if err != nil {
		return "", false, err
	}
	want, ok := checksumForAsset(string(b), asset)
	if !ok {
		return "", false, nil
	}
	return want, true, nil
}

func checksumForAsset(sums, asset string) (string, bool) {
	for _, line := range strings.Split(sums, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		name := strings.TrimPrefix(fields[1], "*")
		if filepath.Base(name) == asset {
			return fields[0], true
		}
	}
	return "", false
}

// unzipWorkers is how many files unzipRuntime writes at once. Writing a new
// file on Windows waits for security software to scan it; several at a time
// hide most of that wait (2026-12-01: 42k files took 30 s on D: and 212 s on
// C: one after the other).
var unzipWorkers = 8

// makeRuntimeLinksHook is makeRuntimeLinks; tests make it fail.
var makeRuntimeLinksHook = makeRuntimeLinks

// unzipRuntime unpacks zipPath into dest (a directory that exists): every
// directory first, then the files unzipWorkers at a time, then the links of a
// slim runtime (rtslim), whose manifest is checked against the zip before
// anything is written.
func unzipRuntime(zipPath, dest string, onProg func(n, total int64)) error {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return zipBroken(err)
	}
	defer r.Close()

	rootPrefix := zipRootPrefix(r.File)
	dest = filepath.Clean(dest)
	type job struct {
		f      *zip.File
		target string
	}
	var jobs []job
	dirs := map[string]bool{}
	names := map[string]bool{}
	var manifest *zip.File
	var total int64
	for _, f := range r.File {
		name, ok := unzipEntryName(f.Name, rootPrefix)
		if !ok || name == "" {
			continue
		}
		target, err := safeJoin(dest, name)
		if err != nil {
			return fmt.Errorf("%w: %w", errZipBroken, err)
		}
		if target == dest {
			continue
		}
		rel := filepath.ToSlash(target[len(dest)+1:])
		names[rel] = true
		if f.FileInfo().IsDir() {
			dirs[target] = true
			continue
		}
		dirs[filepath.Dir(target)] = true
		if rel == rtslim.ManifestName {
			manifest = f
		}
		jobs = append(jobs, job{f, target})
		total += int64(f.UncompressedSize64)
	}
	var links []rtslim.Link
	if manifest != nil {
		b, err := readZipEntry(manifest)
		if err != nil {
			return zipBroken(err)
		}
		if links, err = rtslim.ParseManifest(b); err != nil {
			return fmt.Errorf("%w: %w", errZipBroken, err)
		}
		if err := rtslim.CheckAgainst(links, names); err != nil {
			return fmt.Errorf("%w: %w", errZipBroken, err)
		}
	}

	var mu sync.Mutex
	var last int64
	emit := func(n int64) {
		if onProg == nil || total <= 0 {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if n > total {
			n = total
		}
		if n < last {
			return
		}
		last = n
		onProg(n, total)
	}
	emit(0)

	st := &unzipStats{began: time.Now()}
	dirList := make([]string, 0, len(dirs))
	for d := range dirs {
		dirList = append(dirList, d)
	}
	sort.Strings(dirList)
	for _, d := range dirList {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return err
		}
	}
	st.dirsDone = time.Now()

	var done atomic.Int64
	var failed atomic.Bool
	var firstErr error
	var errOnce sync.Once
	next := make(chan job)
	var wg sync.WaitGroup
	for range min(unzipWorkers, max(len(jobs), 1)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range next {
				if failed.Load() {
					continue
				}
				var wrote int64
				err := copyZipFileTimed(j.f, j.target, func(n int64) {
					emit(done.Add(n - wrote))
					wrote = n
				}, st)
				if err != nil {
					failed.Store(true)
					errOnce.Do(func() { firstErr = err })
					continue
				}
				emit(done.Add(int64(j.f.UncompressedSize64) - wrote))
			}
		}()
	}
	for _, j := range jobs {
		if failed.Load() {
			break
		}
		next <- j
	}
	close(next)
	wg.Wait()
	st.filesDone = time.Now()
	if firstErr != nil {
		return firstErr
	}
	if len(links) > 0 {
		if err := makeRuntimeLinksHook(dest, links); err != nil {
			return err
		}
	}
	st.linksDone = time.Now()
	log.Printf("unzip %s: %s", filepath.Base(dest), st.line(len(dirList), len(jobs), total, len(links), dest))
	emit(total)
	return nil
}

// unzipStats splits an unpack's time (2026-12-01): directories, files (and
// within each file its create, write and close, where antivirus that scans
// every new file shows up), links.
type unzipStats struct {
	began, dirsDone, filesDone, linksDone time.Time

	create, write, close atomic.Int64 // summed over the files, ns

	mu          sync.Mutex
	slowest     time.Duration
	slowestFile string
}

func (s *unzipStats) file(target string, create, write, closing time.Duration) {
	if s == nil {
		return
	}
	s.create.Add(int64(create))
	s.write.Add(int64(write))
	s.close.Add(int64(closing))
	d := create + write + closing
	s.mu.Lock()
	if d > s.slowest {
		s.slowest, s.slowestFile = d, target
	}
	s.mu.Unlock()
}

// line is e.g. "1200 dirs in 310ms; 13200 files (230 MB) in 1m40s, 8 at a
// time, 132 files/s, each on average create 2ms, write 4ms, close 50ms,
// slowest 2.3s (node.exe); 236 links in 420ms".
func (s *unzipStats) line(dirs, files int, bytes int64, links int, dest string) string {
	filesTook := s.filesDone.Sub(s.dirsDone)
	rate := 0.0
	if filesTook > 0 {
		rate = float64(files) / filesTook.Seconds()
	}
	avg := func(sum int64) string {
		if files == 0 {
			return "0s"
		}
		return fmtStepDuration(time.Duration(sum / int64(files)))
	}
	slowest := s.slowestFile
	if rel, err := filepath.Rel(dest, slowest); err == nil {
		slowest = filepath.ToSlash(rel)
	}
	return fmt.Sprintf("%d dirs in %s; %d files (%.1f MB) in %s, %d at a time, %.0f files/s, each on average create %s, write %s, close %s, slowest %s (%s); %d links in %s",
		dirs, fmtStepDuration(s.dirsDone.Sub(s.began)),
		files, float64(bytes)/(1<<20), fmtStepDuration(filesTook), unzipWorkers, rate,
		avg(s.create.Load()), avg(s.write.Load()), avg(s.close.Load()),
		fmtStepDuration(s.slowest), slowest,
		links, fmtStepDuration(s.linksDone.Sub(s.filesDone)))
}

func unzipEntryName(name, rootPrefix string) (string, bool) {
	if rootPrefix != "" {
		if name == rootPrefix || name == strings.TrimSuffix(rootPrefix, "/") {
			return "", false
		}
		if !strings.HasPrefix(name, rootPrefix) {
			return "", false
		}
		name = strings.TrimPrefix(name, rootPrefix)
	}
	if name == "" {
		return "", false
	}
	return name, true
}

func zipRootPrefix(files []*zip.File) string {
	var top string
	for _, f := range files {
		name := strings.TrimPrefix(f.Name, "./")
		rel := strings.SplitN(name, "/", 2)
		if rel[0] == "" {
			continue
		}
		if top == "" {
			top = rel[0]
			continue
		}
		if rel[0] != top {
			return ""
		}
	}
	if top == "" {
		return ""
	}
	// Only strip a single wrapping directory if every entry lives under it
	// and that directory is not the runtime itself (node / VERSION at root).
	for _, keep := range []string{bundledNodeName(), "VERSION", "node_modules"} {
		for _, f := range files {
			base := strings.TrimPrefix(f.Name, "./")
			if base == keep || strings.HasPrefix(base, keep+"/") {
				return ""
			}
		}
	}
	return top + "/"
}

func safeJoin(dir, name string) (string, error) {
	cleaned := filepath.Clean(filepath.Join(dir, filepath.FromSlash(name)))
	prefix := dir + string(os.PathSeparator)
	if cleaned != dir && !strings.HasPrefix(cleaned, prefix) {
		return "", fmt.Errorf("illegal path in zip: %s", name)
	}
	return cleaned, nil
}

func extractZipFile(f *zip.File, target string) error {
	return copyZipFile(f, target, nil)
}

func copyZipFile(f *zip.File, target string, onBytes func(n int64)) error {
	return copyZipFileTimed(f, target, onBytes, nil)
}

// copyZipFileTimed is copyZipFile that adds its create, write and close times
// to st when set.
func copyZipFileTimed(f *zip.File, target string, onBytes func(n int64), st *unzipStats) error {
	rc, err := f.Open()
	if err != nil {
		return zipBroken(err)
	}
	defer rc.Close()
	mode := f.Mode()
	if mode == 0 {
		mode = 0o644
	}
	t0 := time.Now()
	out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	t1 := time.Now()
	// A read error is the zip's (a bad checksum, cut-off data); a write error
	// is this computer's (a full disk, security software) and keeps the zip.
	var src io.Reader = zipEntryReader{rc}
	if onBytes != nil {
		src = &progressReader{r: src, fn: func(n, _ int64) { onBytes(n) }}
	}
	_, copyErr := io.Copy(out, src)
	t2 := time.Now()
	closeErr := out.Close()
	st.file(target, t1.Sub(t0), t2.Sub(t1), time.Since(t2))
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

type zipEntryReader struct{ r io.Reader }

func (z zipEntryReader) Read(b []byte) (int, error) {
	n, err := z.r.Read(b)
	if err != nil && err != io.EOF {
		err = zipBroken(err)
	}
	return n, err
}

// zipBroken marks err as the zip's own fault (errZipBroken), unless it is the
// file system's: a zip security software will not let us read is not broken.
func zipBroken(err error) error {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return err
	}
	return fmt.Errorf("%w: %w", errZipBroken, err)
}
