package app

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
)

func inPlaceUpgrades(t *testing.T, on bool) {
	t.Helper()
	old := upgradeInPlace
	upgradeInPlace = on
	t.Cleanup(func() { upgradeInPlace = old })
}

// runtimeServer serves v<ver>/<asset> for each version from stage and counts
// the zip downloads.
func runtimeServer(t *testing.T, vers ...string) (string, *atomic.Int32) {
	t.Helper()
	stage := t.TempDir()
	for _, v := range vers {
		writeRuntimeZip(t, filepath.Join(stage, "v"+v, runtimeAssetName()), v)
	}
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".zip") {
			hits.Add(1)
		}
		http.FileServer(http.Dir(stage)).ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv.URL, &hits
}

func installRuntimeTree(t *testing.T, dir, ver string) {
	t.Helper()
	for name, body := range map[string]string{
		bundledNodeName(): "",
		"VERSION":         ver + "\n",
		"node_modules/@deepseek-ai/dsh/lib/bin.js": "",
	} {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func oldTrees(t *testing.T, dest string) []string {
	t.Helper()
	olds, _ := filepath.Glob(dest + ".old-*")
	return olds
}

// On Windows an upgrade moves only the old tree (long scanned) and unpacks the
// new one in place: the fresh executables are never renamed (2026-11-30).
func TestUpgradeInPlaceRenamesOnlyTheOldTree(t *testing.T) {
	isolateLookPath(t)
	inPlaceUpgrades(t, true)
	base, _ := runtimeServer(t, "2.0.0")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	installRuntimeTree(t, cache, "1.0.0")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", base+"/v2.0.0")
	stubRuntimeRename(t, func(from, to string) error {
		if from != cache && !strings.HasPrefix(from, cache+".old-") {
			t.Errorf("renamed %s → %s: only the old tree may move", from, to)
		}
		return os.Rename(from, to)
	}, func(error) bool { return false })
	if err := fetchCachedRuntime(context.Background(), nil, "2.0.0"); err != nil {
		t.Fatal(err)
	}
	if got := readRuntimeVersion(cache); got != "2.0.0" || !runtimeLooksValid(cache) {
		t.Fatalf("cache = %q, want a usable 2.0.0", got)
	}
	if got := readRuntimeVersion(keptRuntimeDir()); got != "1.0.0" {
		t.Fatalf("kept = %q, want the replaced 1.0.0", got)
	}
	if olds := oldTrees(t, cache); len(olds) != 0 {
		t.Fatalf("left behind: %v", olds)
	}
}

// A failed in-place upgrade puts the working tree back.
func TestUpgradeInPlaceFailurePutsTheOldTreeBack(t *testing.T) {
	isolateLookPath(t)
	inPlaceUpgrades(t, true)
	// The zip says 3.0.0 where 2.0.0 is pinned: validate refuses it.
	stage := t.TempDir()
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "3.0.0")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	installRuntimeTree(t, cache, "1.0.0")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	if err := fetchCachedRuntime(context.Background(), nil, "2.0.0"); err == nil {
		t.Fatal("a 3.0.0 zip must not satisfy a 2.0.0 pin")
	}
	if got := readRuntimeVersion(cache); got != "1.0.0" || !runtimeLooksValid(cache) {
		t.Fatalf("cache = %q, want the working 1.0.0 back", got)
	}
	if olds := oldTrees(t, cache); len(olds) != 0 {
		t.Fatalf("left behind: %v", olds)
	}
}

// When the old tree cannot be moved back it stays aside, the next install's
// cleanup does not delete it, and the next install puts it back first.
func TestUpgradeInPlaceKeepsTheOldTreeWhenItCannotGoBack(t *testing.T) {
	isolateLookPath(t)
	inPlaceUpgrades(t, true)
	stage := t.TempDir()
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "3.0.0")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	installRuntimeTree(t, cache, "1.0.0")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	stubRuntimeRename(t, func(from, to string) error {
		if strings.HasPrefix(from, cache+".old-") {
			return errHeld
		}
		return os.Rename(from, to)
	}, func(error) bool { return false })
	if err := fetchCachedRuntime(context.Background(), nil, "2.0.0"); err == nil {
		t.Fatal("expected the upgrade to fail")
	}
	olds := oldTrees(t, cache)
	if len(olds) != 1 || readRuntimeVersion(olds[0]) != "1.0.0" || !runtimeLooksValid(olds[0]) {
		t.Fatalf("the working tree is gone: olds = %v", olds)
	}
	if runtimeLooksValid(cache) {
		t.Fatal("the failed tree passes as a runtime")
	}
	cleanOldTrees(cache, runtimeLooksValid)
	if len(oldTrees(t, cache)) != 1 {
		t.Fatal("cleanup deleted the only working tree")
	}
	// Renames work again: the next install restores it before anything else.
	runtimeRename = os.Rename
	restoreAsideTree(cache, runtimeLooksValid)
	if got := readRuntimeVersion(cache); got != "1.0.0" || !runtimeLooksValid(cache) {
		t.Fatalf("cache = %q, want the working 1.0.0 restored", got)
	}
	if len(oldTrees(t, cache)) != 0 {
		t.Fatal("the restored tree is still aside")
	}
}

// Off Windows an upgrade still unpacks next to dest and swaps.
func TestUpgradeSwapsOffWindows(t *testing.T) {
	isolateLookPath(t)
	inPlaceUpgrades(t, false)
	base, _ := runtimeServer(t, "2.0.0")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	installRuntimeTree(t, cache, "1.0.0")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", base+"/v2.0.0")
	swapped := false
	stubRuntimeRename(t, func(from, to string) error {
		if from == cache+".tmp" && to == cache {
			swapped = true
		}
		return os.Rename(from, to)
	}, func(error) bool { return false })
	if err := fetchCachedRuntime(context.Background(), nil, "2.0.0"); err != nil {
		t.Fatal(err)
	}
	if !swapped || readRuntimeVersion(cache) != "2.0.0" {
		t.Fatalf("swapped = %v, cache = %q", swapped, readRuntimeVersion(cache))
	}
}

// A tree that is there but cannot run (node quarantined) is cleared and the
// zip unpacked in place, on every platform: nothing is renamed.
func TestInvalidTreeIsReplacedInPlace(t *testing.T) {
	isolateLookPath(t)
	inPlaceUpgrades(t, false)
	base, _ := runtimeServer(t, "2.0.0")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	installRuntimeTree(t, cache, "1.0.0")
	if err := os.Remove(filepath.Join(cache, bundledNodeName())); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", base+"/v2.0.0")
	stubRuntimeRename(t, func(from, to string) error {
		t.Errorf("renamed %s → %s replacing a broken tree", from, to)
		return errHeld
	}, func(error) bool { return false })
	if err := fetchCachedRuntime(context.Background(), nil, "2.0.0"); err != nil {
		t.Fatal(err)
	}
	if !runtimeLooksValid(cache) || readRuntimeVersion(cache) != "2.0.0" {
		t.Fatal("the broken tree was not replaced")
	}
}

// A zip that downloaded and checked out is kept when the install fails on this
// computer, and the retry uses it without downloading; success removes it.
func TestVerifiedZipIsReusedAfterAFailedInstall(t *testing.T) {
	stage := t.TempDir()
	asset := runtimeAssetName()
	writeRuntimeZip(t, filepath.Join(stage, asset), "9.9.9")
	sum, err := fileSHA256(filepath.Join(stage, asset))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stage, "SHA256SUMS"), []byte(sum+"  "+asset+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, asset) {
			hits.Add(1)
		}
		http.FileServer(http.Dir(stage)).ServeHTTP(w, r)
	}))
	defer srv.Close()
	// An upgrade in place whose old tree cannot be moved aside: a failure on
	// this computer, after the download checked out.
	inPlaceUpgrades(t, true)
	dest := filepath.Join(t.TempDir(), "thing")
	installRuntimeTree(t, dest, "1.0.0")
	blocked := true
	stubRuntimeRename(t, func(from, to string) error {
		if blocked {
			return &os.LinkError{Op: "rename", Old: from, New: to, Err: errHeld}
		}
		return os.Rename(from, to)
	}, func(error) bool { return false })
	install := func() error {
		return installZip(context.Background(), nil, srv.URL, asset, dest, prepLabels{"下载", "安装"}, runtimeLooksValid, func(string) error { return nil })
	}
	if err := install(); err == nil {
		t.Fatal("expected the first install to fail")
	}
	if _, err := os.Stat(dest + ".part"); err != nil {
		t.Fatal("the verified zip was thrown away")
	}
	blocked = false
	if err := install(); err != nil {
		t.Fatal(err)
	}
	if n := hits.Load(); n != 1 {
		t.Fatalf("%d downloads, want 1", n)
	}
	for _, p := range []string{dest + ".part", dest + ".part.json"} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("%s left after success", p)
		}
	}
}

// A kept zip that no longer matches SHA256SUMS (republished) is downloaded
// again.
func TestVerifiedZipIsDroppedWhenRepublished(t *testing.T) {
	stage := t.TempDir()
	asset := runtimeAssetName()
	writeRuntimeZip(t, filepath.Join(stage, asset), "9.9.9")
	srv := httptest.NewServer(http.FileServer(http.Dir(stage)))
	defer srv.Close()
	part := filepath.Join(t.TempDir(), "thing.part")
	zipURL := srv.URL + "/" + asset
	if err := downloadZip(context.Background(), nil, "", part, zipURL, srv.URL+"/SHA256SUMS", asset); err != nil {
		t.Fatal(err)
	}
	if _, ok := verifiedZip(context.Background(), part, zipURL, srv.URL+"/SHA256SUMS", asset); !ok {
		t.Fatal("a verified zip with no SHA256SUMS listing must be reused")
	}
	if err := os.WriteFile(filepath.Join(stage, "SHA256SUMS"), []byte(strings.Repeat("0", 64)+"  "+asset+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok := verifiedZip(context.Background(), part, zipURL, srv.URL+"/SHA256SUMS", asset); ok {
		t.Fatal("a zip SHA256SUMS no longer lists was reused")
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("the stale zip was kept")
	}
}

// A verified zip whose unpacked tree fails the check is kept: on Windows that
// is mostly security software quarantining node.exe, and downloading 292MB
// again at every retry cannot help.
func TestRefusedTreeKeepsTheVerifiedZip(t *testing.T) {
	stage := t.TempDir()
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	srv := httptest.NewServer(http.FileServer(http.Dir(stage)))
	defer srv.Close()
	dest := filepath.Join(t.TempDir(), "thing")
	err := installZip(context.Background(), nil, srv.URL, runtimeAssetName(), dest, prepLabels{"下载", "安装"}, runtimeLooksValid, func(string) error { return errors.New("wrong version") })
	if !errors.Is(err, errBadTree) {
		t.Fatalf("err = %v, want errBadTree", err)
	}
	if _, err := os.Stat(dest + ".part"); err != nil {
		t.Fatal("the verified zip was thrown away after a refused tree")
	}
}

// A removal that fails part way (Windows: the marker goes first, a held
// node.exe stays) never leaves an unmarked tree that passes as a runtime, and
// the working tree aside is neither deleted nor lost.
func TestHalfDeletedTreeStaysMarked(t *testing.T) {
	isolateLookPath(t)
	inPlaceUpgrades(t, true)
	stage := t.TempDir()
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "3.0.0")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	installRuntimeTree(t, cache, "1.0.0")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	oldRemove, oldRename := runtimeRemoveAll, discardRename
	t.Cleanup(func() { runtimeRemoveAll, discardRename = oldRemove, oldRename })
	// The tree cannot be renamed away (a held file), and RemoveAll deletes
	// the marker and VERSION, then stops at node.
	discardRename = func(string, string) error { return errHeld }
	runtimeRemoveAll = func(dir string) error {
		_ = os.Remove(filepath.Join(dir, unpackingMarker))
		_ = os.Remove(filepath.Join(dir, "VERSION"))
		return &fs.PathError{Op: "unlinkat", Path: filepath.Join(dir, bundledNodeName()), Err: errHeld}
	}
	if err := fetchCachedRuntime(context.Background(), nil, "2.0.0"); err == nil {
		t.Fatal("a 3.0.0 zip must not satisfy a 2.0.0 pin")
	}
	if runtimeLooksValid(cache) {
		t.Fatal("a half-deleted tree passes as a runtime")
	}
	olds := oldTrees(t, cache)
	if len(olds) != 1 || readRuntimeVersion(olds[0]) != "1.0.0" {
		t.Fatalf("the working tree aside is gone: %v", olds)
	}
	cleanOldTrees(cache, runtimeLooksValid)
	if len(oldTrees(t, cache)) != 1 {
		t.Fatal("cleanup deleted the only working tree")
	}
	// Removal works again: the next install puts the working tree back first.
	runtimeRemoveAll, discardRename = oldRemove, oldRename
	restoreAsideTree(cache, runtimeLooksValid)
	if got := readRuntimeVersion(cache); got != "1.0.0" || !runtimeLooksValid(cache) {
		t.Fatalf("cache = %q, want the working 1.0.0 back", got)
	}
}

// A zip that cannot be read is thrown away, not reused.
func TestBrokenZipIsDiscarded(t *testing.T) {
	stage := t.TempDir()
	if err := os.WriteFile(filepath.Join(stage, "thing.zip"), []byte("not a zip"), 0o644); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.FileServer(http.Dir(stage)))
	defer srv.Close()
	dest := filepath.Join(t.TempDir(), "thing")
	err := installZip(context.Background(), nil, srv.URL, "thing.zip", dest, prepLabels{"下载", "安装"}, runtimeLooksValid, func(string) error { return nil })
	if !errors.Is(err, errZipBroken) {
		t.Fatalf("err = %v, want errZipBroken", err)
	}
	if _, err := os.Stat(dest + ".part"); !os.IsNotExist(err) {
		t.Fatal("a broken zip was kept")
	}
}

// Office and bsk take the in-place route too, and a marked tree is never
// taken for an install.
func TestOfficeAndBSKRefuseAMarkedTree(t *testing.T) {
	office := t.TempDir()
	for _, p := range []string{filepath.Join(office, "primary-runtime", "runtime.json"), officePython(office)} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(office, "VERSION"), []byte(officeVersion), 0o644); err != nil {
		t.Fatal(err)
	}
	bsk := t.TempDir()
	if err := os.WriteFile(bskBinary(bsk), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bsk, "VERSION"), []byte(bskVersion), 0o644); err != nil {
		t.Fatal(err)
	}
	if checkOffice(office) != nil || checkBSK(bsk) != nil || !bskPresent(bsk) {
		t.Fatal("complete trees must pass")
	}
	for _, dir := range []string{office, bsk} {
		if err := os.WriteFile(filepath.Join(dir, unpackingMarker), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if checkOffice(office) == nil || checkBSK(bsk) == nil || bskPresent(bsk) {
		t.Fatal("a marked tree passed as installed")
	}
}

func TestBSKFirstInstallRenamesNothing(t *testing.T) {
	stage := t.TempDir()
	asset := bskAssetName()
	zipPath := filepath.Join(stage, asset)
	writeTestZip(t, zipPath, map[string]string{filepath.Base(bskBinary("")): "bin", "VERSION": bskVersion})
	t.Setenv("QIAO_BSK_BASE_URL", fileURL(stage))
	dir := filepath.Join(t.TempDir(), "bsk")
	t.Setenv("QIAO_BSK_DIR", dir)
	stubRuntimeRename(t, func(from, to string) error {
		t.Errorf("renamed %s → %s", from, to)
		return errHeld
	}, func(error) bool { return false })
	if err := ensureBSK(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	if err := checkBSK(dir); err != nil {
		t.Fatal(err)
	}
}

// Two installs into one dest at once do not trample each other.
func TestConcurrentInstallsIntoOneDest(t *testing.T) {
	isolateLookPath(t)
	base, _ := runtimeServer(t, "9.9.9")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", base+"/v9.9.9")
	var wg sync.WaitGroup
	errs := make([]error, 3)
	for i := range errs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs[i] = fetchCachedRuntime(context.Background(), nil, "9.9.9")
		}(i)
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if !runtimeLooksValid(cache) {
		t.Fatal("no usable runtime after concurrent installs")
	}
}

// The advice names what to do about the actual failure; reinstalling Qiao,
// which leaves the runtime alone, is never it.
func TestRuntimeInstallAdvice(t *testing.T) {
	disk := &fs.PathError{Op: "write", Path: "x", Err: syscall.ENOSPC}
	perm := &fs.PathError{Op: "rename", Path: "x", Err: syscall.EACCES}
	cases := []struct {
		err  error
		want string
	}{
		{fmt.Errorf("download x: %w", errors.New("dial tcp: i/o timeout")), "检查网络"},
		{fmt.Errorf("%w（60 秒没收到新数据）", errDownloadStalled), "卡住"},
		{installLocalError{disk}, "磁盘空间不够"},
		{installLocalError{errors.New("marker")}, "安装没完成"},
	}
	if blockedBySecurity(perm) {
		cases = append(cases, struct {
			err  error
			want string
		}{installLocalError{perm}, blockedAdvice()})
	}
	for _, c := range cases {
		got := runtimeInstallAdvice(c.err)
		if !strings.Contains(got, c.want) || strings.Contains(got, "重新安装") || strings.Contains(got, "dial tcp") || strings.Contains(got, "marker") || strings.Contains(got, "write x") {
			t.Errorf("advice(%v) = %q, want %q", c.err, got, c.want)
		}
	}
}

// A failed rename over the installed client leaves it in place.
func TestCopyFileKeepsTheInstalledExeWhenTheRenameFails(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "new.exe"), filepath.Join(dir, "qiao.exe")
	if err := os.WriteFile(src, []byte("new"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	old := installRename
	installRename = func(string, string) error { return errHeld }
	t.Cleanup(func() { installRename = old })
	if err := copyFile(src, dst); err == nil {
		t.Fatal("expected the failed rename")
	}
	if b, _ := os.ReadFile(dst); string(b) != "old" {
		t.Fatalf("installed exe = %q, want it untouched", b)
	}
}

// The client exe swap waits out a busy file like the runtime tree does.
func TestSwapClientExeWaitsOutABusyFile(t *testing.T) {
	dir := t.TempDir()
	current, src := filepath.Join(dir, "qiao.exe"), filepath.Join(dir, "new.exe")
	for p, b := range map[string]string{current: "old", src: "new"} {
		if err := os.WriteFile(p, []byte(b), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	calls := 0
	stubRuntimeRename(t, func(from, to string) error {
		calls++
		if from == src && calls < 4 {
			return errHeld
		}
		return os.Rename(from, to)
	}, func(err error) bool { return errors.Is(err, errHeld) })
	if err := swapClientExe(current, src, current+".old"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(current); string(b) != "new" {
		t.Fatalf("current = %q", b)
	}
}

// A second applyAllUpdates while one runs does nothing.
func TestApplyAllUpdatesRunsOneAtATime(t *testing.T) {
	applyingUpdates.Store(true)
	t.Cleanup(func() { applyingUpdates.Store(false) })
	// With the gate held it must return before touching dsh or offer (nil).
	applyAllUpdates(context.Background(), nil, func(PrepProgress) { t.Error("emitted while another run holds the gate") }, func() {}, nil, nil)
}

func writeTestZip(t *testing.T, path string, files map[string]string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := zip.NewWriter(f)
	for name, body := range files {
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate}
		hdr.SetMode(0o755)
		fw, err := w.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
}
