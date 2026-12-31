package app

import (
	"archive/tar"
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/klauspost/compress/zstd"
)

type tarMember struct {
	name string
	typ  byte
	mode int64
	body string
	link string
}

// writeTestTarZst writes members as a .tar.zst at path (zstd's default level;
// the client reads any level and window up to --long=27).
func writeTestTarZst(t *testing.T, path string, members []tarMember) {
	t.Helper()
	var raw bytes.Buffer
	tw := tar.NewWriter(&raw)
	for _, m := range members {
		h := &tar.Header{Name: m.name, Typeflag: m.typ, Mode: m.mode, Size: int64(len(m.body)), Linkname: m.link}
		if m.typ != tar.TypeReg {
			h.Size = 0
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if m.typ == tar.TypeReg {
			if _, err := tw.Write([]byte(m.body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	zw, err := zstd.NewWriter(&out)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := zw.Write(raw.Bytes()); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, out.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestUntarZstRuntimeUnpacksFilesDirsAndModes(t *testing.T) {
	old := zstInlineMax
	zstInlineMax = 16 // the big file goes the streamed way
	t.Cleanup(func() { zstInlineMax = old })
	dir := t.TempDir()
	archive := filepath.Join(dir, "rt.part")
	big := strings.Repeat("node binary ", 100)
	writeTestTarZst(t, archive, []tarMember{
		{name: "./", typ: tar.TypeDir, mode: 0o755},
		{name: "./VERSION", typ: tar.TypeReg, mode: 0o644, body: "0.3.0-rc.2\n"},
		{name: "./node", typ: tar.TypeReg, mode: 0o755, body: big},
		{name: "node_modules/@deepseek-ai/dsh/", typ: tar.TypeDir, mode: 0o755},
		{name: "node_modules/@deepseek-ai/dsh/package.json", typ: tar.TypeReg, mode: 0o644, body: `{"name":"@deepseek-ai/dsh"}`},
		{name: "node_modules/x/deep/a.js", typ: tar.TypeReg, mode: 0o644, body: "1"},
	})
	if !isZstArchive(archive) {
		t.Fatal("not taken for a zstd archive")
	}
	dest := filepath.Join(dir, "out")
	if err := os.MkdirAll(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	var last, total int64
	if err := unpackArchive(archive, dest, func(n, tot int64) { last, total = n, tot }); err != nil {
		t.Fatal(err)
	}
	if total == 0 || last != total {
		t.Errorf("progress ended at %d/%d", last, total)
	}
	for name, want := range map[string]string{"VERSION": "0.3.0-rc.2\n", "node": big, "node_modules/x/deep/a.js": "1"} {
		got, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(name)))
		if err != nil || string(got) != want {
			t.Errorf("%s = %q, %v", name, got, err)
		}
	}
	if runtime.GOOS != "windows" {
		fi, err := os.Stat(filepath.Join(dest, "node"))
		if err != nil || fi.Mode().Perm()&0o100 == 0 {
			t.Errorf("node lost its exec bit: %v %v", fi.Mode(), err)
		}
	}
}

func TestUntarZstRuntimeRefusesEscapesAndLinks(t *testing.T) {
	for name, members := range map[string][]tarMember{
		"parent path": {{name: "../evil", typ: tar.TypeReg, mode: 0o644, body: "x"}},
		"symlink":     {{name: "ln", typ: tar.TypeSymlink, link: "/etc/passwd"}},
		"hard link":   {{name: "a", typ: tar.TypeReg, mode: 0o644, body: "x"}, {name: "b", typ: tar.TypeLink, link: "a"}},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			archive := filepath.Join(dir, "a.tar.zst")
			writeTestTarZst(t, archive, members)
			dest := filepath.Join(dir, "out")
			if err := os.MkdirAll(dest, 0o755); err != nil {
				t.Fatal(err)
			}
			err := untarZstRuntime(archive, dest, nil)
			if !errors.Is(err, errZipBroken) {
				t.Fatalf("err = %v, want errZipBroken", err)
			}
			if _, err := os.Lstat(filepath.Join(dir, "evil")); err == nil {
				t.Fatal("wrote outside dest")
			}
		})
	}
}

func TestUntarZstRuntimeBrokenArchiveIsBroken(t *testing.T) {
	dir := t.TempDir()
	archive := filepath.Join(dir, "a.tar.zst")
	writeTestTarZst(t, archive, []tarMember{{name: "VERSION", typ: tar.TypeReg, mode: 0o644, body: strings.Repeat("v", 5000)}})
	b, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	// Cut it short: a download that ended early without anyone noticing.
	if err := os.WriteFile(archive, b[:len(b)/2], 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "out")
	if err := os.MkdirAll(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := unpackArchive(archive, dest, nil); !errors.Is(err, errZipBroken) {
		t.Fatalf("err = %v, want errZipBroken", err)
	}
}

func TestUnpackArchiveStillReadsZips(t *testing.T) {
	dir := t.TempDir()
	archive := filepath.Join(dir, "rt.part")
	writeTestZip(t, archive, map[string]string{"VERSION": "0.2.2\n", "node": "bin"})
	if isZstArchive(archive) {
		t.Fatal("a zip taken for zstd")
	}
	dest := filepath.Join(dir, "out")
	if err := os.MkdirAll(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := unpackArchive(archive, dest, nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(filepath.Join(dest, "VERSION")); string(got) != "0.2.2\n" {
		t.Errorf("VERSION = %q", got)
	}
}

func TestRuntimeAndOfficeAssetsAreTarZst(t *testing.T) {
	for _, name := range []string{runtimeAssetName(), runtimeSlimAssetName(), officeAssetName()} {
		if !strings.HasSuffix(name, archiveZstSuffix) {
			t.Errorf("%s is not a .tar.zst", name)
		}
	}
	if !strings.HasSuffix(runtimeSlimAssetName(), "-slim"+archiveZstSuffix) {
		t.Errorf("slim = %s", runtimeSlimAssetName())
	}
	if partPath("/x/rt", runtimeSlimAssetName()) != "/x/rt.slim.part" || partPath("/x/rt", runtimeAssetName()) != "/x/rt.part" {
		t.Error("slim and full downloads share a part file")
	}
}
