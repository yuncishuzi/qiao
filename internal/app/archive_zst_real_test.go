package app

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// TestTarZstMatchesItsZipReal unpacks a real .tar.zst made by
// cmd/runtime-archive from a real zip, and checks every file against the zip.
// Opt-in:
//
//	go run -mod=mod ./cmd/runtime-archive office.zip | zstd -19 --long=27 -T0 -o office.tar.zst
//	QIAO_REAL_ZIP=office.zip QIAO_REAL_TARZST=office.tar.zst go test -mod=mod -run TestTarZstMatchesItsZipReal -v ./internal/app/
func TestTarZstMatchesItsZipReal(t *testing.T) {
	zipPath, zstPath := os.Getenv("QIAO_REAL_ZIP"), os.Getenv("QIAO_REAL_TARZST")
	if zipPath == "" || zstPath == "" {
		t.Skip("set QIAO_REAL_ZIP and QIAO_REAL_TARZST")
	}
	dest := t.TempDir()
	began := time.Now()
	if err := unpackArchive(zstPath, dest, nil); err != nil {
		t.Fatal(err)
	}
	t.Logf("unpacked %s in %s (%d files)", filepath.Base(zstPath), time.Since(began).Round(time.Millisecond), countFiles(dest))
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	prefix := zipRootPrefix(r.File)
	n := 0
	for _, f := range r.File {
		name, ok := unzipEntryName(f.Name, prefix)
		if !ok || name == "" || f.FileInfo().IsDir() {
			continue
		}
		want, err := readZipEntry(f)
		if err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(name)))
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("%s differs (%v)", name, err)
		}
		// Windows has no exec bit.
		if fi, err := os.Stat(filepath.Join(dest, filepath.FromSlash(name))); runtime.GOOS != "windows" && err == nil && f.Mode().Perm()&0o100 != 0 && fi.Mode().Perm()&0o100 == 0 {
			t.Fatalf("%s lost its exec bit", name)
		}
		n++
	}
	if links, ok, _ := readRuntimeLinks(dest); ok && len(links) > 0 {
		// A slim runtime: its links add files to the count.
		t.Logf("%d links made", len(links))
	} else if got := countFiles(dest); got != n {
		t.Fatalf("%d files unpacked, the zip has %d", got, n)
	}
	if node := filepath.Join(dest, bundledNodeName()); fileExists(node) {
		out, err := exec.Command(node, "-e", "console.log(require(require.resolve('@deepseek-ai/dsh/package.json', {paths: [process.argv[1]]})).version)", dest).CombinedOutput()
		if err != nil {
			t.Fatalf("node cannot load dsh from the unpacked runtime: %v %s", err, out)
		}
		t.Logf("node loads dsh %s", bytes.TrimSpace(out))
	}
	t.Logf("%d files match", n)
	// The same files from the zip, for comparison on this machine.
	zipDest := t.TempDir()
	began = time.Now()
	if err := unpackArchive(zipPath, zipDest, nil); err != nil {
		t.Fatal(err)
	}
	t.Logf("the zip unpacks in %s", time.Since(began).Round(time.Millisecond))
	_ = io.Discard
}
