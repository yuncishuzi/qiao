package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeZip(t *testing.T, path string, files map[string]os.FileMode, link string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for name, mode := range files {
		h := &zip.FileHeader{Name: name, Method: zip.Deflate}
		h.SetMode(mode)
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("body of " + name)); err != nil {
			t.Fatal(err)
		}
	}
	if link != "" {
		h := &zip.FileHeader{Name: link}
		h.SetMode(os.ModeSymlink | 0o777)
		w, _ := zw.CreateHeader(h)
		_, _ = w.Write([]byte("target"))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	f.Close()
}

func TestReproducibleRootLevelTar(t *testing.T) {
	in := filepath.Join(t.TempDir(), "rt.zip")
	writeZip(t, in, map[string]os.FileMode{
		"dsh-runtime/VERSION":                  0o644,
		"dsh-runtime/bin/tool":                 0o755,
		"dsh-runtime/node_modules/a/index.js":  0o644,
		"dsh-runtime/node_modules/a/b/deep.js": 0o644,
	}, "")
	var first, second bytes.Buffer
	if err := run(in, &first); err != nil {
		t.Fatal(err)
	}
	if err := run(in, &second); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first.Bytes(), second.Bytes()) {
		t.Fatal("two runs gave different bytes")
	}
	tr := tar.NewReader(&first)
	var names []string
	modes := map[string]int64{}
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, h.Name)
		modes[h.Name] = h.Mode
		if !h.ModTime.Equal(mtime) || h.Uid != 0 || h.Uname != "" {
			t.Errorf("%s: time %v owner %d %q", h.Name, h.ModTime, h.Uid, h.Uname)
		}
	}
	got := strings.Join(names, " ")
	want := "bin/ node_modules/ node_modules/a/ node_modules/a/b/ VERSION bin/tool node_modules/a/b/deep.js node_modules/a/index.js"
	if got != want {
		t.Errorf("members\n got %s\nwant %s", got, want)
	}
	if modes["bin/tool"] != 0o755 || modes["VERSION"] != 0o644 {
		t.Errorf("modes %v", modes)
	}
}

func TestRuntimeAtTheRootIsNotUnwrapped(t *testing.T) {
	in := filepath.Join(t.TempDir(), "rt.zip")
	writeZip(t, in, map[string]os.FileMode{"node_modules/x.js": 0o644, "node_modules/y.js": 0o644}, "")
	var out bytes.Buffer
	if err := run(in, &out); err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(out.Bytes(), []byte("node_modules/x.js")) {
		t.Error("node_modules was taken for a wrapping directory")
	}
}

func TestSymlinkBecomesAFileLikeTheZipClientMakesIt(t *testing.T) {
	in := filepath.Join(t.TempDir(), "rt.zip")
	writeZip(t, in, map[string]os.FileMode{"a/VERSION": 0o644}, "a/ln")
	var out bytes.Buffer
	if err := run(in, &out); err != nil {
		t.Fatal(err)
	}
	tr := tar.NewReader(&out)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			t.Fatal("no ln member")
		}
		if err != nil {
			t.Fatal(err)
		}
		if h.Name != "ln" {
			continue
		}
		body, _ := io.ReadAll(tr)
		if h.Typeflag != tar.TypeReg || string(body) != "target" {
			t.Fatalf("ln: type %q body %q", h.Typeflag, body)
		}
		return
	}
}
