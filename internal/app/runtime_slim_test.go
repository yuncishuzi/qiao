package app

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"qiao/internal/rtslim"
)

// zipDir zips the tree at root (files only, as published runtimes are), with
// exec bits kept.
func zipDir(t *testing.T, root, zipPath string) {
	t.Helper()
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	err = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		fi, err := d.Info()
		if err != nil {
			return err
		}
		hdr, err := zip.FileInfoHeader(fi)
		if err != nil {
			return err
		}
		hdr.Name, hdr.Method = filepath.ToSlash(rel), zip.Deflate
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		_, err = w.Write(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
}

// slimZip writes the slim zip of full to slim with rtslim, as publishing does.
func slimZip(t *testing.T, full, slim string) rtslim.Stats {
	t.Helper()
	r, err := zip.OpenReader(full)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	out, err := os.Create(slim)
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	st, err := rtslim.Slim(&r.Reader, out)
	if err != nil {
		t.Fatal(err)
	}
	return st
}

// slimTestRuntime is a launchable test runtime (node, VERSION, dsh's bin.js)
// with three identical nested copies of z.
func slimTestRuntime(t *testing.T, ver string) string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{
		"VERSION": ver + "\n",
		"node_modules/@deepseek-ai/dsh/package.json": `{"name":"@deepseek-ai/dsh","version":"` + ver + `"}`,
		"node_modules/@deepseek-ai/dsh/lib/bin.js":   "",
		"node_modules/@deepseek-ai/dsh/src/bin.ts":   "",
	}
	for _, at := range []string{"node_modules/a/node_modules/z", "node_modules/b/node_modules/z", "node_modules/@s/c/node_modules/z"} {
		files[at+"/package.json"] = `{"name":"z","version":"4.6.6"}`
		files[at+"/index.js"] = "module.exports = 'z'\n"
		files[at+"/v4/中文 name.js"] = "// lazily loaded\n"
	}
	for rel, body := range files {
		writeTestFile(t, filepath.Join(root, filepath.FromSlash(rel)), body)
	}
	writeTestFile(t, filepath.Join(root, bundledNodeName()), "#!/bin/sh\n")
	if err := os.Chmod(filepath.Join(root, bundledNodeName()), 0o755); err != nil {
		t.Fatal(err)
	}
	return root
}

func stageSlimRuntime(t *testing.T, ver string, withSums bool) (stage string) {
	t.Helper()
	stage = t.TempDir()
	tree := slimTestRuntime(t, ver)
	full := filepath.Join(stage, runtimeAssetName())
	zipDir(t, tree, full)
	slim := filepath.Join(stage, runtimeSlimAssetName())
	if st := slimZip(t, full, slim); st.Links != 2 {
		t.Fatalf("slim stats %+v", st)
	}
	if withSums {
		writeSums(t, stage, runtimeAssetName(), runtimeSlimAssetName())
	}
	return stage
}

func writeSums(t *testing.T, stage string, assets ...string) {
	t.Helper()
	var b strings.Builder
	for _, a := range assets {
		sum, err := fileSHA256(filepath.Join(stage, a))
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&b, "%s  %s\n", sum, a)
	}
	if err := os.WriteFile(filepath.Join(stage, "SHA256SUMS"), []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
}

func checkSlimTree(t *testing.T, root string) {
	t.Helper()
	if !runtimeLooksValid(root) {
		t.Fatal("slim runtime not valid")
	}
	links, ok, err := readRuntimeLinks(root)
	if err != nil || !ok || len(links) != 2 {
		t.Fatalf("links %v ok=%v err=%v", links, ok, err)
	}
	for _, l := range links {
		link, target := linkPaths(root, l)
		if !dirLinkPointsTo(link, target) {
			t.Fatalf("%s does not point at %s", link, target)
		}
		b, err := os.ReadFile(filepath.Join(link, "v4", "中文 name.js"))
		if err != nil || string(b) != "// lazily loaded\n" {
			t.Fatalf("through %s: %q %v", link, b, err)
		}
		if runtime.GOOS != "windows" {
			if got, _ := os.Readlink(link); filepath.IsAbs(got) {
				t.Fatalf("symlink %s is absolute: %s", link, got)
			}
		}
	}
	if _, err := os.Stat(filepath.Join(root, "node_modules/@deepseek-ai/dsh/src/bin.ts")); err == nil {
		t.Fatal("TypeScript source unpacked from the slim zip")
	}
}

func TestFetchCachedRuntimePrefersTheSlimZip(t *testing.T) {
	isolateLookPath(t)
	stage := stageSlimRuntime(t, "9.9.9", true)
	cache := filepath.Join(t.TempDir(), "cache")
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	t.Setenv("DSH_RUNTIME_DIR", cache)
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	checkSlimTree(t, cache)
	if _, ok := cacheRuntimeCommand(); !ok {
		t.Fatal("cacheRuntimeCommand should hit")
	}
}

// A release without the slim zip (every one before it), or whose
// SHA256SUMS cannot be read, installs the full zip as before.
func TestFetchCachedRuntimeFullWhenNoSlimListed(t *testing.T) {
	isolateLookPath(t)
	for _, sums := range []bool{false, true} {
		stage := stageSlimRuntime(t, "9.9.9", false)
		if sums {
			writeSums(t, stage, runtimeAssetName())
		}
		cache := filepath.Join(t.TempDir(), "cache")
		t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
		t.Setenv("DSH_RUNTIME_DIR", cache)
		if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
			t.Fatal(err)
		}
		if _, ok, _ := readRuntimeLinks(cache); ok {
			t.Fatalf("sums=%v: slim zip installed though SHA256SUMS does not list it", sums)
		}
		if _, err := os.Stat(filepath.Join(cache, "node_modules/b/node_modules/z/index.js")); err != nil {
			t.Fatal("full tree incomplete")
		}
	}
}

// rewriteManifest replaces the slim zip's link manifest with body.
func rewriteManifest(t *testing.T, slim, body string) {
	t.Helper()
	r, err := zip.OpenReader(slim)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, f := range r.File {
		if f.Name == rtslim.ManifestName {
			w, _ := zw.Create(f.Name)
			_, _ = io.WriteString(w, body)
			continue
		}
		if err := zw.Copy(f); err != nil {
			t.Fatal(err)
		}
	}
	r.Close()
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(slim, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

// A slim zip whose manifest is broken or does not fit falls back to the full
// zip from the same place; nothing of it is left behind.
func TestFetchCachedRuntimeFallsBackFromABadSlimZip(t *testing.T) {
	isolateLookPath(t)
	for name, body := range map[string]string{
		"not json":       `{"format":1,"links":[`,
		"newer format":   `{"format":2,"links":[]}`,
		"escapes":        `{"format":1,"links":[{"link":"node_modules/b/node_modules/z","target":"node_modules/../../z"}]}`,
		"missing target": `{"format":1,"links":[{"link":"node_modules/b/node_modules/z","target":"node_modules/q/node_modules/z"}]}`,
		"link is a file": `{"format":1,"links":[{"link":"node_modules/a/node_modules/z","target":"node_modules/b/node_modules/z"}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			stage := stageSlimRuntime(t, "9.9.9", false)
			rewriteManifest(t, filepath.Join(stage, runtimeSlimAssetName()), body)
			writeSums(t, stage, runtimeAssetName(), runtimeSlimAssetName())
			cache := filepath.Join(t.TempDir(), "cache")
			t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
			t.Setenv("DSH_RUNTIME_DIR", cache)
			if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
				t.Fatal(err)
			}
			if _, ok, _ := readRuntimeLinks(cache); ok {
				t.Fatal("the bad slim zip was installed")
			}
			if !runtimeLooksValid(cache) {
				t.Fatal("full runtime not installed")
			}
			for _, rel := range []string{"node_modules/a/node_modules/z/index.js", "node_modules/b/node_modules/z/index.js"} {
				if fi, err := os.Lstat(filepath.Join(cache, rel)); err != nil || !fi.Mode().IsRegular() {
					t.Fatalf("%s: %v", rel, err)
				}
			}
		})
	}
}

// Links that cannot be made (here: a file sits where the parent should be,
// standing in for a refused junction) fall back to the full zip.
func TestFetchCachedRuntimeFallsBackWhenLinksFail(t *testing.T) {
	isolateLookPath(t)
	stage := stageSlimRuntime(t, "9.9.9", true)
	cache := filepath.Join(t.TempDir(), "cache")
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	t.Setenv("DSH_RUNTIME_DIR", cache)
	old := makeRuntimeLinksHook
	makeRuntimeLinksHook = func(string, []rtslim.Link) error { return fmt.Errorf("%w: refused", errLinks) }
	t.Cleanup(func() { makeRuntimeLinksHook = old })
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := readRuntimeLinks(cache); ok || !runtimeLooksValid(cache) {
		t.Fatal("full runtime not installed after the links failed")
	}
}

func TestRuntimeZipOverride(t *testing.T) {
	isolateLookPath(t)
	stage := stageSlimRuntime(t, "9.9.9", false)
	cache := filepath.Join(t.TempDir(), "cache")
	t.Setenv("DSH_RUNTIME_BASE_URL", "http://127.0.0.1:1/nothing-here")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("QIAO_RUNTIME_ZIP", filepath.Join(stage, runtimeSlimAssetName()))
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	checkSlimTree(t, cache)
}

// A QIAO_RUNTIME_ZIP left on a machine never holds a runtime back: a release
// build ignores it, a zip of another version is ignored, and the normal
// sources install the pinned runtime.
func TestRuntimeZipOverrideNeverBlocks(t *testing.T) {
	isolateLookPath(t)
	other := stageSlimRuntime(t, "1.0.0", false)
	real := stageSlimRuntime(t, "9.9.9", true)
	for name, setup := range map[string]func(){
		"other version": func() {
			t.Setenv("QIAO_RUNTIME_ZIP", filepath.Join(other, runtimeSlimAssetName()))
		},
		"release build": func() {
			// The right version, but the full zip: installed only if read.
			t.Setenv("QIAO_RUNTIME_ZIP", filepath.Join(stageSlimRuntime(t, "9.9.9", false), runtimeAssetName()))
			// A pinned runtime is what says release (or test) build; a test
			// build has no UpdateBaseURL and must ignore the zip all the same.
			old, oldUpdate := RuntimeBaseURL, UpdateBaseURL
			RuntimeBaseURL, UpdateBaseURL = "https://example.test/runtime", ""
			t.Cleanup(func() { RuntimeBaseURL, UpdateBaseURL = old, oldUpdate })
		},
		"broken zip": func() {
			bad := filepath.Join(t.TempDir(), "bad.zip")
			_ = os.WriteFile(bad, []byte("not a zip"), 0o644)
			t.Setenv("QIAO_RUNTIME_ZIP", bad)
		},
	} {
		t.Run(name, func(t *testing.T) {
			setup()
			cache := filepath.Join(t.TempDir(), "cache")
			t.Setenv("DSH_RUNTIME_DIR", cache)
			useTestRuntimeBase(t, fileURL(real))
			if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
				t.Fatal(err)
			}
			if got := readRuntimeVersion(cache); got != "9.9.9" {
				t.Fatalf("installed %q", got)
			}
			// From the normal source (its slim zip), not the variable's zip.
			if _, ok, _ := readRuntimeLinks(cache); !ok {
				t.Fatal("QIAO_RUNTIME_ZIP was used")
			}
		})
	}
}

// countingServer serves stage over HTTP and counts requests per file.
func countingServer(t *testing.T, stage string) (string, func(name string) int) {
	t.Helper()
	var mu sync.Mutex
	hits := map[string]int{}
	files := http.FileServer(http.Dir(stage))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits[path.Base(r.URL.Path)]++
		mu.Unlock()
		files.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv.URL, func(name string) int {
		mu.Lock()
		defer mu.Unlock()
		return hits[name]
	}
}

// A slim zip that did not make a working runtime here is not tried again for
// that version.
func TestSlimRefusedOnceIsNotTriedAgain(t *testing.T) {
	isolateLookPath(t)
	stage := stageSlimRuntime(t, "9.9.9", true)
	url, hits := countingServer(t, stage)
	cache := filepath.Join(t.TempDir(), "cache")
	t.Setenv("DSH_RUNTIME_BASE_URL", url)
	t.Setenv("DSH_RUNTIME_DIR", cache)
	old := makeRuntimeLinksHook
	makeRuntimeLinksHook = func(string, []rtslim.Link) error { return fmt.Errorf("%w: refused", errLinks) }
	t.Cleanup(func() { makeRuntimeLinksHook = old })
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	if hits(runtimeSlimAssetName()) == 0 {
		t.Fatal("slim zip never tried")
	}
	before := hits(runtimeSlimAssetName())
	if err := os.RemoveAll(cache); err != nil {
		t.Fatal(err)
	}
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	if hits(runtimeSlimAssetName()) != before {
		t.Fatal("slim zip tried again after it failed here")
	}
	if !runtimeLooksValid(cache) {
		t.Fatal("full runtime not installed")
	}
}

// Where no directory link can be made (exFAT, FAT32), the slim zip is never
// downloaded.
func TestSlimSkippedWithoutDirLinks(t *testing.T) {
	isolateLookPath(t)
	stage := stageSlimRuntime(t, "9.9.9", true)
	url, hits := countingServer(t, stage)
	cache := filepath.Join(t.TempDir(), "cache")
	t.Setenv("DSH_RUNTIME_BASE_URL", url)
	t.Setenv("DSH_RUNTIME_DIR", cache)
	old := probeDirLinksHook
	probeDirLinksHook = func(string) error { return errors.New("not supported") }
	t.Cleanup(func() { probeDirLinksHook = old })
	if err := fetchCachedRuntime(context.Background(), nil, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	if hits(runtimeSlimAssetName()) != 0 || hits("SHA256SUMS") == 0 && hits(runtimeAssetName()) == 0 {
		t.Fatalf("slim %d, full %d", hits(runtimeSlimAssetName()), hits(runtimeAssetName()))
	}
	if _, ok, _ := readRuntimeLinks(cache); ok || !runtimeLooksValid(cache) {
		t.Fatal("full runtime not installed")
	}
}

func TestProbeDirLinksOnDisk(t *testing.T) {
	dir := t.TempDir()
	// What a probe that crashed half way leaves: a link into a live tree.
	live := filepath.Join(t.TempDir(), "live")
	writeTestFile(t, filepath.Join(live, "keep.txt"), "x")
	stale := filepath.Join(dir, linkProbePrefix+"123")
	if err := os.MkdirAll(stale, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := makeDirLink(filepath.Join(stale, "link"), live); err != nil {
		t.Fatal(err)
	}
	if !isOwnInstallEntry(linkProbePrefix + "123") {
		t.Fatal("uninstall would leave a link probe behind")
	}
	if err := probeDirLinksOnDisk(dir); err != nil {
		t.Fatal(err)
	}
	if left, _ := os.ReadDir(dir); len(left) != 0 {
		t.Fatalf("probe left %v", left)
	}
	if _, err := os.Stat(filepath.Join(live, "keep.txt")); err != nil {
		t.Fatal("clearing an old probe went through its link")
	}
}

// The slim and the full zip download to different part files: a failed slim
// try leaves a half-downloaded full zip alone, so it resumes.
func TestSlimTryKeepsTheFullPartialDownload(t *testing.T) {
	isolateLookPath(t)
	stage := stageSlimRuntime(t, "9.9.9", true)
	url, _ := countingServer(t, stage)
	cache := filepath.Join(t.TempDir(), "cache")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	if partPath(cache, runtimeSlimAssetName()) == partPath(cache, runtimeAssetName()) {
		t.Fatal("one part file for both zips")
	}
	full := partPath(cache, runtimeAssetName())
	_ = os.MkdirAll(filepath.Dir(full), 0o755)
	b, _ := os.ReadFile(filepath.Join(stage, runtimeAssetName()))
	if err := os.WriteFile(full, b[:len(b)/2], 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writePartialMeta(full, partialMeta{URL: url + "/" + runtimeAssetName(), Total: int64(len(b))}); err != nil {
		t.Fatal(err)
	}
	old := makeRuntimeLinksHook
	makeRuntimeLinksHook = func(string, []rtslim.Link) error { return fmt.Errorf("%w: refused", errLinks) }
	t.Cleanup(func() { makeRuntimeLinksHook = old })
	if err := installRuntimeAsset(context.Background(), nil, url, runtimeSlimAssetName(), "9.9.9"); !errors.Is(err, errLinks) {
		t.Fatalf("err = %v", err)
	}
	if fi, err := os.Stat(full); err != nil || fi.Size() != int64(len(b)/2) {
		t.Fatalf("the full zip's partial download is gone: %v", err)
	}
	if off := partialOffset(full, url+"/"+runtimeAssetName()); off != int64(len(b)/2) {
		t.Fatalf("resume offset %d", off)
	}
}

func TestSplitZipLocation(t *testing.T) {
	base, asset := splitZipLocation("https://example.test/a/b/x-slim.zip")
	if base != "https://example.test/a/b" || asset != "x-slim.zip" {
		t.Fatalf("%q %q", base, asset)
	}
	dir := t.TempDir()
	base, asset = splitZipLocation(filepath.Join(dir, "r.zip"))
	if base != dir || asset != "r.zip" {
		t.Fatalf("%q %q", base, asset)
	}
}

// A tree renamed as a whole (a swap, the kept copy put back) gets its links
// set again before launch; a lost link is made again; a corrupt manifest makes
// the tree invalid.
func TestEnsureRuntimeLinksAfterRename(t *testing.T) {
	isolateLookPath(t)
	stage := stageSlimRuntime(t, "9.9.9", false)
	a := filepath.Join(t.TempDir(), "rt-a")
	if err := os.MkdirAll(a, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := unzipRuntime(filepath.Join(stage, runtimeSlimAssetName()), a, nil); err != nil {
		t.Fatal(err)
	}
	b := filepath.Join(filepath.Dir(a), "rt-b")
	if err := os.Rename(a, b); err != nil {
		t.Fatal(err)
	}
	links, _, _ := readRuntimeLinks(b)
	link0, _ := linkPaths(b, links[0])
	if err := os.Remove(link0); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_RUNTIME_DIR", b)
	if _, ok := cacheRuntimeCommand(); !ok {
		t.Fatal("renamed slim runtime not launchable")
	}
	checkSlimTree(t, b)

	// A link replaced by a real directory with content is left alone, and
	// the runtime is not launched with it.
	link1, _ := linkPaths(b, links[1])
	if err := os.Remove(link1); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(link1, "user.txt"), "x")
	if _, ok := cacheRuntimeCommand(); ok {
		t.Fatal("launched with a link that is a real directory")
	}
	if _, err := os.Stat(filepath.Join(link1, "user.txt")); err != nil {
		t.Fatal("a real directory at a link was deleted")
	}

	if err := os.WriteFile(filepath.Join(b, rtslim.ManifestName), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	if runtimeLooksValid(b) {
		t.Fatal("a tree with a corrupt manifest passed for a runtime")
	}
}

// Deleting a tree never deletes what a link in it points to: a renamed
// runtime's links (junctions on Windows are absolute) point into the live one.
func TestRemoveAllNoFollowKeepsLinkTargets(t *testing.T) {
	dir := t.TempDir()
	live := filepath.Join(dir, "live", "node_modules", "z")
	writeTestFile(t, filepath.Join(live, "package.json"), "{}")
	old := filepath.Join(dir, "old")
	if err := os.MkdirAll(filepath.Join(old, "node_modules", "a", "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := makeDirLink(filepath.Join(old, "node_modules", "a", "node_modules", "z"), live); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(old, "VERSION"), "1")
	if err := removeAllNoFollow(old); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("old tree still there")
	}
	if _, err := os.Stat(filepath.Join(live, "package.json")); err != nil {
		t.Fatal("deleting the old tree went through its link")
	}
	// discardTree and cleanOldTrees go through runtimeRemoveAll.
	if fmt.Sprintf("%p", runtimeRemoveAll) != fmt.Sprintf("%p", removeAllNoFollow) {
		t.Fatal("runtimeRemoveAll is not removeAllNoFollow")
	}
}

// The parallel unpack writes every file whole, with its mode, and reports
// progress that only goes forward and ends at the total.
func TestUnzipRuntimeParallelWritesEveryFile(t *testing.T) {
	src := t.TempDir()
	rng := rand.New(rand.NewSource(1))
	want := map[string][]byte{}
	for i := range 600 {
		rel := fmt.Sprintf("node_modules/p%d/d%d/f%d.js", i%37, i%5, i)
		b := make([]byte, rng.Intn(40000))
		rng.Read(b)
		want[rel] = b
		writeTestFile(t, filepath.Join(src, filepath.FromSlash(rel)), string(b))
	}
	writeTestFile(t, filepath.Join(src, "VERSION"), "1\n")
	want["VERSION"] = []byte("1\n")
	if runtime.GOOS != "windows" {
		if err := os.Chmod(filepath.Join(src, "VERSION"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	zp := filepath.Join(t.TempDir(), "rt.zip")
	zipDir(t, src, zp)
	dest := filepath.Join(t.TempDir(), "out")
	if err := os.MkdirAll(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	var last, total int64
	if err := unzipRuntime(zp, dest, func(n, tot int64) {
		if n < last {
			t.Errorf("progress went backwards: %d -> %d", last, n)
		}
		last, total = n, tot
	}); err != nil {
		t.Fatal(err)
	}
	if last != total || total == 0 {
		t.Fatalf("progress ended at %d/%d", last, total)
	}
	for rel, b := range want {
		got, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(rel)))
		if err != nil || !bytes.Equal(got, b) {
			t.Fatalf("%s: %d bytes, want %d (%v)", rel, len(got), len(b), err)
		}
	}
	if runtime.GOOS != "windows" {
		if fi, _ := os.Stat(filepath.Join(dest, "VERSION")); fi.Mode().Perm()&0o100 == 0 {
			t.Fatal("exec bit lost")
		}
	}
}

// A file the zip cannot give (a bad CRC) fails the unpack as the zip's fault.
func TestUnzipRuntimeParallelReportsABrokenEntry(t *testing.T) {
	src := t.TempDir()
	for i := range 50 {
		writeTestFile(t, filepath.Join(src, fmt.Sprintf("f%02d.js", i)), strings.Repeat("x", 1000+i))
	}
	zp := filepath.Join(t.TempDir(), "rt.zip")
	f, err := os.Create(zp)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for i := range 50 {
		w, _ := zw.CreateHeader(&zip.FileHeader{Name: fmt.Sprintf("f%02d.js", i), Method: zip.Store})
		_, _ = io.WriteString(w, strings.Repeat("x", 1000+i))
	}
	_ = zw.Close()
	_ = f.Close()
	b, _ := os.ReadFile(zp)
	// Flip a byte of one stored file's data.
	i := bytes.Index(b, []byte(strings.Repeat("x", 1030)))
	b[i+5] = 'y'
	_ = os.WriteFile(zp, b, 0o644)
	dest := filepath.Join(t.TempDir(), "out")
	_ = os.MkdirAll(dest, 0o755)
	if err := unzipRuntime(zp, dest, nil); !errors.Is(err, errZipBroken) {
		t.Fatalf("err = %v, want errZipBroken", err)
	}
}

// The startup pack from a slim zip and from its unpacked tree are the same,
// and both serve the copy the links point to.
func TestStartupPackFromSlimRuntime(t *testing.T) {
	full := t.TempDir()
	packTestTree(t, full)
	stage := t.TempDir()
	zipDir(t, full, filepath.Join(stage, "full.zip"))
	slim := filepath.Join(stage, "slim.zip")
	if st := slimZip(t, filepath.Join(stage, "full.zip"), slim); st.Links != 1 {
		t.Fatalf("stats %+v", st)
	}
	root := filepath.Join(t.TempDir(), "rt")
	_ = os.MkdirAll(root, 0o755)
	if err := unzipRuntime(slim, root, nil); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.OpenReader(slim)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()

	fromFull := packTestInput(t, full, embeddedPluginsHash())
	fromDir := packTestInput(t, root, embeddedPluginsHash())
	fromZip := fromDir
	fromZip.rt = newZipPackSource(&zr.Reader)
	_, f, fd := buildTestPack(t, fromFull)
	_, a, ad := buildTestPack(t, fromDir)
	_, b, bd := buildTestPack(t, fromZip)
	fj, _ := json.Marshal(f)
	aj, _ := json.Marshal(a)
	bj, _ := json.Marshal(b)
	if !bytes.Equal(aj, bj) || !bytes.Equal(ad, bd) {
		t.Fatalf("slim zip and directory builds differ:\n%s\n%s", aj, bj)
	}
	// The manifest's canonical copy (a) is the real one here too: the same
	// pack as from the full tree.
	if !bytes.Equal(aj, fj) || !bytes.Equal(ad, fd) {
		t.Fatalf("slim and full builds differ:\n%s\n%s", aj, fj)
	}

	// A manifest that names the linked copy first: the pack serves the real
	// one, which is what node loads through the link.
	m := packTestManifest(t, embeddedPluginsHash())
	m.Dedupe = [][]string{{"z@4.6.6", "rt:node_modules/b/node_modules/z", "rt:node_modules/a/node_modules/z"}}
	fromDir.manifest = m
	_, c, _ := buildTestPack(t, fromDir)
	if c.D["rt:node_modules/b/node_modules/z"] != "rt:node_modules/a/node_modules/z" {
		t.Fatalf("dedupe %v", c.D)
	}
	for p := range c.F {
		if strings.HasPrefix(p, "rt:node_modules/b/node_modules/z/") {
			t.Fatalf("pack serves the linked path %s", p)
		}
	}
	if got := c.R["rt:node_modules/b/index.js\x00z\x00"+m.Conds[1]]; got[0] != "rt:node_modules/a/node_modules/z/index.js" {
		t.Fatalf("b's require('z') → %v", got)
	}
}
