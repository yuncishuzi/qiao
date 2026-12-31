package main

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"path/filepath"
	"testing"

	"qiao/internal/rtslim"
)

func writeZip(t *testing.T, path string, files map[string]string) {
	t.Helper()
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for name, body := range files {
		fw, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(fw, body)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func origFiles() map[string]string {
	return map[string]string{
		"VERSION": "1\n",
		"node":    "bin",
		"node_modules/a/node_modules/z/package.json": `{"name":"z","version":"1.0.0"}`,
		"node_modules/a/node_modules/z/index.js":     "1\n",
		"node_modules/b/node_modules/z/package.json": `{"name":"z","version":"1.0.0"}`,
		"node_modules/b/node_modules/z/index.js":     "1\n",
		"node_modules/b/src/x.ts":                    "let x: number\n",
		"node_modules/b/README.md":                   "# b\n",
	}
}

func TestRunAndCheck(t *testing.T) {
	dir := t.TempDir()
	in, out := filepath.Join(dir, "full.zip"), filepath.Join(dir, "slim.zip")
	writeZip(t, in, origFiles())
	if err := run(in, out); err != nil {
		t.Fatal(err)
	}
}

func checkCase(t *testing.T, slim map[string]string) error {
	t.Helper()
	dir := t.TempDir()
	in, out := filepath.Join(dir, "full.zip"), filepath.Join(dir, "slim.zip")
	writeZip(t, in, origFiles())
	writeZip(t, out, slim)
	r, err := zip.OpenReader(in)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	return check(out, &r.Reader)
}

func TestCheckFindsLostFiles(t *testing.T) {
	links, _ := rtslim.MarshalManifest([]rtslim.Link{{Link: "node_modules/b/node_modules/z", Target: "node_modules/a/node_modules/z"}})
	good := map[string]string{
		"VERSION": "1\n",
		"node":    "bin",
		"node_modules/a/node_modules/z/package.json": `{"name":"z","version":"1.0.0"}`,
		"node_modules/a/node_modules/z/index.js":     "1\n",
		rtslim.ManifestName:                          string(links),
	}
	if err := checkCase(t, good); err != nil {
		t.Fatalf("good slim zip refused: %v", err)
	}
	lost := map[string]string{}
	for k, v := range good {
		lost[k] = v
	}
	delete(lost, "node")
	if err := checkCase(t, lost); err == nil {
		t.Fatal("a slim zip without node passed")
	}
	// No link for b's z: its files are simply gone.
	nolink := map[string]string{}
	for k, v := range good {
		nolink[k] = v
	}
	delete(nolink, rtslim.ManifestName)
	if err := checkCase(t, nolink); err == nil {
		t.Fatal("dropped copy without a link passed")
	}
}

func TestCheckRefusesALinkToOtherBytes(t *testing.T) {
	files := origFiles()
	files["node_modules/b/node_modules/z/index.js"] = "2\n"
	dir := t.TempDir()
	in, out := filepath.Join(dir, "full.zip"), filepath.Join(dir, "slim.zip")
	writeZip(t, in, files)
	links, _ := rtslim.MarshalManifest([]rtslim.Link{{Link: "node_modules/b/node_modules/z", Target: "node_modules/a/node_modules/z"}})
	writeZip(t, out, map[string]string{
		"VERSION": "1\n",
		"node":    "bin",
		"node_modules/a/node_modules/z/package.json": `{"name":"z","version":"1.0.0"}`,
		"node_modules/a/node_modules/z/index.js":     "1\n",
		rtslim.ManifestName:                          string(links),
	})
	r, err := zip.OpenReader(in)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if err := check(out, &r.Reader); err == nil {
		t.Fatal("a link to different bytes passed")
	}
}
