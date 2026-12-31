package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func writeRuntimeZip(t *testing.T, zipPath, version string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(zipPath), 0o755); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := zip.NewWriter(f)
	add := func(name, body string, mode os.FileMode) {
		t.Helper()
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate}
		hdr.SetMode(mode)
		fw, err := w.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(fw, body); err != nil {
			t.Fatal(err)
		}
	}
	add(bundledNodeName(), "#!/bin/sh\n", 0o755)
	add("VERSION", version+"\n", 0o644)
	add("node_modules/@deepseek-ai/dsh/lib/bin.js", "", 0o644)
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
}

func fileURL(path string) string {
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(path)}
	return u.String()
}

func TestFetchCachedRuntimeFileURL(t *testing.T) {
	isolateLookPath(t)
	stage := t.TempDir()
	cache := filepath.Join(t.TempDir(), "cache")
	const channelVer = "9.9.9"
	zipPath := filepath.Join(stage, runtimeAssetName())
	writeRuntimeZip(t, zipPath, channelVer)
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	t.Setenv("DSH_RUNTIME_DIR", cache)
	if err := fetchCachedRuntime(context.Background(), nil, channelVer); err != nil {
		t.Fatal(err)
	}
	if !runtimeLooksValid(cache) {
		t.Fatal("cache missing node or bin.js")
	}
	if got := readRuntimeVersion(cache); got != channelVer {
		t.Fatalf("VERSION = %q, want %q", got, channelVer)
	}
	argv, ok := cacheRuntimeCommand()
	if !ok {
		t.Fatal("cacheRuntimeCommand should hit")
	}
	if argv[0] != filepath.Join(cache, bundledNodeName()) {
		t.Fatalf("node = %s", argv[0])
	}
}

func TestFetchCachedRuntimeChecksum(t *testing.T) {
	isolateLookPath(t)
	stage := t.TempDir()
	cache := filepath.Join(t.TempDir(), "cache")
	asset := runtimeAssetName()
	zipPath := filepath.Join(stage, asset)
	writeRuntimeZip(t, zipPath, "9.9.9")
	sum, err := fileSHA256(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stage, "SHA256SUMS"), []byte(sum+"  "+asset+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	t.Setenv("DSH_RUNTIME_DIR", cache)
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
}

// A download that is not the pinned version is rejected and leaves no cache.
func TestFetchCachedRuntimeRejectsOtherVersion(t *testing.T) {
	isolateLookPath(t)
	stage := t.TempDir()
	cache := filepath.Join(t.TempDir(), "cache")
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	t.Setenv("DSH_RUNTIME_DIR", cache)
	if err := fetchCachedRuntime(context.Background(), nil, "0.2.1-rc.2"); err == nil {
		t.Fatal("a 9.9.9 zip must not satisfy a 0.2.1-rc.2 pin")
	}
	if runtimeLooksValid(cache) {
		t.Fatal("rejected runtime was installed")
	}
}

func TestFetchCachedRuntimeNeedsAPin(t *testing.T) {
	if err := fetchCachedRuntime(context.Background(), nil, ""); err == nil {
		t.Fatal("an empty pin must fail")
	}
}

func TestChecksumForAsset(t *testing.T) {
	sums := "abc  dsh-runtime-darwin-arm64.zip\ndef *other.zip\n"
	got, ok := checksumForAsset(sums, "dsh-runtime-darwin-arm64.zip")
	if !ok || got != "abc" {
		t.Fatalf("got %q ok=%v", got, ok)
	}
}

func TestThrottlePrepDownload(t *testing.T) {
	var n atomic.Int32
	fn := throttlePrep(func(PrepProgress) { n.Add(1) }, 40*time.Millisecond)
	fn(PrepProgress{Stage: "download", Bytes: 1, Total: 100})
	fn(PrepProgress{Stage: "download", Bytes: 2, Total: 100})
	if n.Load() != 1 {
		t.Fatalf("dropped intermediate = %d", n.Load())
	}
	time.Sleep(50 * time.Millisecond)
	fn(PrepProgress{Stage: "download", Bytes: 3, Total: 100})
	if n.Load() != 2 {
		t.Fatalf("after interval = %d", n.Load())
	}
	fn(PrepProgress{Stage: "download", Bytes: 100, Total: 100})
	if n.Load() != 3 {
		t.Fatalf("final flush = %d", n.Load())
	}
	fn(PrepProgress{Stage: "unpack"})
	if n.Load() != 4 {
		t.Fatalf("non-download = %d", n.Load())
	}
}

func TestUnzipRuntimeReportsProgress(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "rt.zip")
	writeRuntimeZip(t, zipPath, "1.0.0")
	dest := filepath.Join(dir, "out")
	if err := os.MkdirAll(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	var lastN, lastTot int64
	var reports int
	if err := unzipRuntime(zipPath, dest, func(n, tot int64) {
		reports++
		if tot <= 0 {
			t.Fatalf("total = %d", tot)
		}
		if n < lastN {
			t.Fatalf("progress went backwards: %d -> %d", lastN, n)
		}
		lastN, lastTot = n, tot
	}); err != nil {
		t.Fatal(err)
	}
	if reports == 0 || lastN != lastTot {
		t.Fatalf("reports=%d n=%d total=%d", reports, lastN, lastTot)
	}
	if !runtimeLooksValid(dest) {
		t.Fatal("unzipped tree missing node or bin.js")
	}
}

func TestRuntimeAssetName(t *testing.T) {
	name := runtimeAssetName()
	if name == "" || !strings.HasSuffix(name, archiveZstSuffix) {
		t.Fatalf("asset = %q", name)
	}
}

func TestRuntimeSourcesEnvOverrides(t *testing.T) {
	t.Setenv("DSH_RUNTIME_BASE_URL", "https://example.test/runtime/")
	oldBase := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = oldBase })
	RuntimeBaseURL = ""
	got := runtimeSources("1.2.3")
	if len(got) != 1 || got[0].base != "https://example.test/runtime" {
		t.Fatalf("got %#v", got)
	}
	// A build with a pinned runtime (release, test) ignores the variable: the
	// zip and its SHA256SUMS would both come from wherever it points.
	RuntimeBaseURL = "https://kb.example.test/downloads/qiao/runtime"
	got = runtimeSources("1.2.3")
	if len(got) != 1 || got[0].base != "https://kb.example.test/downloads/qiao/runtime/v1.2.3" {
		t.Fatalf("a pinned build used DSH_RUNTIME_BASE_URL: %#v", got)
	}
}

// The runtime overrides are for development builds only: a test build has no
// UpdateBaseURL but a pinned runtime, and ignores them like a release
// (QIAO_RUNTIME_ZIP: TestRuntimeZipOverrideNeverBlocks "release build").
func TestTestFlavorIgnoresRuntimeOverrides(t *testing.T) {
	setFlavor(t, "test")
	oldBase, oldUpdate := RuntimeBaseURL, UpdateBaseURL
	t.Cleanup(func() { RuntimeBaseURL, UpdateBaseURL = oldBase, oldUpdate })
	RuntimeBaseURL, UpdateBaseURL = "https://kb.example.test/runtime", "https://kb.example.test/updates"
	applyFlavor()
	if UpdateBaseURL != "" || !runtimePinned() {
		t.Fatalf("test flavor: update %q pinned %v", UpdateBaseURL, runtimePinned())
	}
	t.Setenv("DSH_RUNTIME_BASE_URL", "https://attacker.example/runtime")
	if u := runtimeBaseOverride(); u != "" {
		t.Fatalf("test build honoured DSH_RUNTIME_BASE_URL=%q", u)
	}
}

// The pinned version's own directory is the only source; without a download
// address there is none.
func TestRuntimeSourcesPinnedDirectoryOnly(t *testing.T) {
	t.Setenv("DSH_RUNTIME_BASE_URL", "")
	oldBase := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = oldBase })
	RuntimeBaseURL = "https://kb.example.test/downloads/qiao/runtime/"
	got := runtimeSources("0.2.1-rc.2")
	if len(got) != 1 || got[0].base != "https://kb.example.test/downloads/qiao/runtime/v0.2.1-rc.2" {
		t.Fatalf("got %#v", got)
	}
	RuntimeBaseURL = ""
	if got := runtimeSources("0.2.1-rc.2"); len(got) != 0 {
		t.Fatalf("without RuntimeBaseURL: %#v", got)
	}
}

func fileSHA256(path string) (string, error) {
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

// A download whose connection ends early must not look like a good file, and
// the error has to say how far it got: that is the only trace a Windows build
// (no console) leaves of a 52MB download dying.
func TestInstallZipRejectsAShortDownload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/SHA256SUMS") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Length", "4096")
		_, _ = w.Write(bytes.Repeat([]byte("x"), 32))
		// The handler returns: the connection ends 4064 bytes short.
	}))
	defer srv.Close()
	dest := filepath.Join(t.TempDir(), "thing")
	err := installZip(context.Background(), nil, srv.URL, "thing.zip", dest, prepLabels{"正在下载", "正在安装"}, runtimeLooksValid, func(string) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "32/4096") {
		t.Fatalf("err = %v", err)
	}
	if _, statErr := os.Stat(dest); statErr == nil {
		t.Fatal("a short download left a tree behind")
	}
}

// The old tree is moved aside first, so a locked file cannot make the swap
// fail with nothing to show for it.
func TestInstallZipSwapsTheOldTreeAside(t *testing.T) {
	stage := t.TempDir()
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	srv := httptest.NewServer(http.FileServer(http.Dir(stage)))
	defer srv.Close()
	dest := filepath.Join(t.TempDir(), "thing")
	if err := os.MkdirAll(filepath.Join(dest, "old"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := installZip(context.Background(), nil, srv.URL, runtimeAssetName(), dest, prepLabels{"正在下载", "正在安装"}, func(string) bool { return true }, func(dir string) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dest, "old")); err == nil {
		t.Fatal("the old tree is still in place")
	}
	entries, err := os.ReadDir(filepath.Dir(dest))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "thing.old-") {
			t.Fatalf("the old tree was left behind as %s", e.Name())
		}
	}
}

// Switching between two pinned runtimes downloads each only once: the one
// replaced is kept and swapped back in (a dev build of main and the installed
// release on one Mac, 2026-11-15).
func TestFetchCachedRuntimeSwitchesBackWithoutDownloading(t *testing.T) {
	isolateLookPath(t)
	stage := t.TempDir()
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, runtimeAssetName()) {
			hits.Add(1)
		}
		http.FileServer(http.Dir(stage)).ServeHTTP(w, r)
	}))
	defer srv.Close()
	for _, ver := range []string{"1.0.0", "2.0.0"} {
		writeRuntimeZip(t, filepath.Join(stage, "v"+ver, runtimeAssetName()), ver)
	}
	t.Setenv("DSH_RUNTIME_DIR", cache)
	fetch := func(ver string) {
		t.Helper()
		t.Setenv("DSH_RUNTIME_BASE_URL", srv.URL+"/v"+ver)
		if err := fetchCachedRuntime(context.Background(), nil, ver); err != nil {
			t.Fatal(err)
		}
		if got := readRuntimeVersion(cache); got != ver {
			t.Fatalf("cache is %q, want %q", got, ver)
		}
	}
	fetch("1.0.0")
	fetch("2.0.0")
	if got := readRuntimeVersion(cache + keptRuntimeSuffix); got != "1.0.0" {
		t.Fatalf("kept = %q, want the replaced 1.0.0", got)
	}
	fetch("1.0.0")
	fetch("2.0.0")
	fetch("1.0.0")
	if n := hits.Load(); n != 2 {
		t.Fatalf("%d downloads, want 2 (one per version)", n)
	}
	if got := readRuntimeVersion(cache + keptRuntimeSuffix); got != "2.0.0" {
		t.Fatalf("kept = %q, want 2.0.0", got)
	}
	entries, _ := os.ReadDir(filepath.Dir(cache))
	if len(entries) != 2 {
		names := []string{}
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("left in the cache's directory: %v, want only the runtime and the kept one", names)
	}
}

// A kept tree of another version, or a broken one, is not used.
func TestKeptRuntimeOnlyWhenItIsTheVersion(t *testing.T) {
	isolateLookPath(t)
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	if err := os.MkdirAll(cache+keptRuntimeSuffix, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache+keptRuntimeSuffix, "VERSION"), []byte("1.0.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if useKeptRuntime("1.0.0") {
		t.Fatal("a kept tree without node was used")
	}
	if useKeptRuntime("2.0.0") {
		t.Fatal("a kept tree of another version was used")
	}
}

// rangeServer serves stage's files with Range support. While cut > 0 a full or
// range answer stops after cut bytes and then hangs, like a line that dies part
// way; ranges records each request's Range header.
func rangeServer(t *testing.T, stage string, cut *atomic.Int64, ranges *[]string) *httptest.Server {
	t.Helper()
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		*ranges = append(*ranges, r.Header.Get("Range"))
		mu.Unlock()
		b, err := os.ReadFile(filepath.Join(stage, filepath.Base(r.URL.Path)))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		from := int64(0)
		if v := r.Header.Get("Range"); v != "" {
			if _, err := fmt.Sscanf(v, "bytes=%d-", &from); err != nil || from >= int64(len(b)) {
				w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
				return
			}
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", from, len(b)-1, len(b)))
			w.Header().Set("Content-Length", strconv.Itoa(len(b)-int(from)))
			w.WriteHeader(http.StatusPartialContent)
		} else {
			w.Header().Set("Content-Length", strconv.Itoa(len(b)))
		}
		body := b[from:]
		if n := cut.Load(); n > 0 && int64(len(body)) > n {
			_, _ = w.Write(body[:n])
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			<-r.Context().Done()
			return
		}
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func shortStall(t *testing.T) {
	t.Helper()
	previous := downloadStallTimeout
	downloadStallTimeout = 200 * time.Millisecond
	t.Cleanup(func() { downloadStallTimeout = previous })
}

// A download that stalls part way is given up after downloadStallTimeout,
// keeps what it got, and the next try asks only for the rest; the checksum
// still covers the whole file.
func TestInstallZipResumesAStalledDownload(t *testing.T) {
	shortStall(t)
	stage := t.TempDir()
	asset := runtimeAssetName()
	zipPath := filepath.Join(stage, asset)
	writeRuntimeZip(t, zipPath, "9.9.9")
	sum, err := fileSHA256(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stage, "SHA256SUMS"), []byte(sum+"  "+asset+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var cut atomic.Int64
	cut.Store(100)
	var ranges []string
	srv := rangeServer(t, stage, &cut, &ranges)
	dest := filepath.Join(t.TempDir(), "rt")
	install := func() error {
		return installZip(context.Background(), nil, srv.URL, asset, dest, prepLabels{"正在下载", "正在安装"}, runtimeLooksValid, func(dir string) error {
			if !runtimeLooksValid(dir) {
				return errors.New("not a runtime")
			}
			return nil
		})
	}
	start := time.Now()
	err = install()
	if !errors.Is(err, errDownloadStalled) {
		t.Fatalf("first try: err = %v", err)
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Fatalf("the stall took %s to notice", took)
	}
	if fi, err := os.Stat(dest + ".part"); err != nil || fi.Size() != 100 {
		t.Fatalf("partial = %v, %v", fi, err)
	}
	cut.Store(0)
	if err := install(); err != nil {
		t.Fatal(err)
	}
	if got := ranges[len(ranges)-2]; got != "bytes=100-" {
		t.Fatalf("second try asked for %q (all: %q)", got, ranges)
	}
	if !runtimeLooksValid(dest) {
		t.Fatal("the resumed download did not install")
	}
	if _, err := os.Stat(dest + ".part"); !os.IsNotExist(err) {
		t.Fatalf("the partial file stayed after the install: %v", err)
	}
	if _, err := os.Stat(dest + ".part.json"); !os.IsNotExist(err) {
		t.Fatalf("the partial meta stayed after the install: %v", err)
	}
}

// A server that ignores Range sends the whole file; the partial is replaced,
// not appended to.
func TestInstallZipStartsOverWhenRangeIsIgnored(t *testing.T) {
	stage := t.TempDir()
	asset := runtimeAssetName()
	writeRuntimeZip(t, filepath.Join(stage, asset), "9.9.9")
	srv := httptest.NewServer(http.FileServer(http.Dir(stage)))
	defer srv.Close()
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Del("Range")
		srv.Config.Handler.ServeHTTP(w, r)
	}))
	defer plain.Close()
	dest := filepath.Join(t.TempDir(), "rt")
	zipURL := plain.URL + "/" + asset
	fi, err := os.Stat(filepath.Join(stage, asset))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dest+".part", []byte("garbage"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writePartialMeta(dest+".part", partialMeta{URL: zipURL, Total: fi.Size()}); err != nil {
		t.Fatal(err)
	}
	if err := installZip(context.Background(), nil, plain.URL, asset, dest, prepLabels{"正在下载", "正在安装"}, runtimeLooksValid, func(dir string) error {
		if !runtimeLooksValid(dir) {
			return errors.New("not a runtime")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// A partial left by another file (another address or length) is not resumed.
func TestPartialOffsetOnlyForTheSameFile(t *testing.T) {
	part := filepath.Join(t.TempDir(), "rt.part")
	if err := os.WriteFile(part, []byte("12345"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writePartialMeta(part, partialMeta{URL: "https://a.test/x.zip", Total: 10}); err != nil {
		t.Fatal(err)
	}
	if got := partialOffset(part, "https://a.test/x.zip"); got != 5 {
		t.Fatalf("same file: %d", got)
	}
	if got := partialOffset(part, "https://a.test/y.zip"); got != 0 {
		t.Fatalf("other file: %d", got)
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("a partial of another file was kept")
	}
}

func TestParseContentRange(t *testing.T) {
	for _, c := range []struct {
		in          string
		from, total int64
		ok          bool
	}{
		{"bytes 100-199/200", 100, 200, true},
		{"bytes 0-0/*", 0, -1, true},
		{"items 1-2/3", 0, 0, false},
		{"bytes 5-9", 0, 0, false},
	} {
		from, total, ok := parseContentRange(c.in)
		if from != c.from || total != c.total || ok != c.ok {
			t.Fatalf("%q: %d %d %v", c.in, from, total, ok)
		}
	}
}

// A first install unpacks straight into place: no directory is renamed, so
// security software that refuses to move a tree of fresh executables (Windows,
// 2026-11-30) cannot stop it.
func TestFetchCachedRuntimeFirstInstallRenamesNothing(t *testing.T) {
	isolateLookPath(t)
	stage := t.TempDir()
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	t.Setenv("DSH_RUNTIME_DIR", cache)
	stubRuntimeRename(t, func(from, to string) error {
		t.Errorf("renamed %s → %s on a first install", from, to)
		return errHeld
	}, func(error) bool { return false })
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	if !runtimeLooksValid(cache) || readRuntimeVersion(cache) != "9.9.9" {
		t.Fatal("first install did not leave a usable 9.9.9 runtime")
	}
	if _, err := os.Lstat(filepath.Join(cache, unpackingMarker)); err == nil {
		t.Fatal("the unpacking marker was left behind")
	}
}

// A tree an interrupted first install left (still marked) is never used, and
// the next try clears it and unpacks in place again.
func TestFetchCachedRuntimeClearsAnUnfinishedFirstInstall(t *testing.T) {
	isolateLookPath(t)
	stage := t.TempDir()
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	t.Setenv("DSH_RUNTIME_DIR", cache)
	// What an unpack cut off after node and bin.js landed looks like.
	for _, name := range []string{bundledNodeName(), "node_modules/@deepseek-ai/dsh/lib/bin.js", "stray", unpackingMarker} {
		p := filepath.Join(cache, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if runtimeLooksValid(cache) {
		t.Fatal("a marked, unfinished tree passed as a runtime")
	}
	stubRuntimeRename(t, func(from, to string) error {
		t.Errorf("renamed %s → %s while clearing an unfinished install", from, to)
		return errHeld
	}, func(error) bool { return false })
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	if !runtimeLooksValid(cache) {
		t.Fatal("reinstall did not leave a usable runtime")
	}
	if _, err := os.Lstat(filepath.Join(cache, "stray")); err == nil {
		t.Fatal("the unfinished tree was not cleared first")
	}
}
